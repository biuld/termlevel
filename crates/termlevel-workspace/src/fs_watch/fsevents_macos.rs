//! Zed-style macOS recursive workspace watcher built directly on CoreServices
//! `FSEventStream` + libdispatch (`FSEventStreamSetDispatchQueue`).
//!
//! One persistent `FSEventStream` is shared per canonical workspace root across
//! directory subscribers (`WatchDirs`), using 0 file descriptors per watched
//! folder and never restarting when expanded folders change. Open-file
//! subscriptions use kqueue so successive writes on open handles are observed. Uses `kFSEventStreamCreateFlagFileEvents` and
//! `kFSEventStreamCreateFlagNoDefer` for low-latency path-level events.

use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, CString, OsStr, c_char, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use super::{WatchEvent, WatchEventKind, lock};

type CFAllocatorRef = *const c_void;
type CFStringRef = *const c_void;
type CFArrayRef = *const c_void;
type CFIndex = isize;
type CFTimeInterval = f64;
type FSEventStreamRef = *mut c_void;
type ConstFSEventStreamRef = *const c_void;
type FSEventStreamEventFlags = u32;
type FSEventStreamEventId = u64;
type FSEventStreamCreateFlags = u32;
type DispatchQueue = *mut c_void;

const CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const FS_EVENT_STREAM_EVENT_ID_SINCE_NOW: FSEventStreamEventId = 0xFFFF_FFFF_FFFF_FFFF;
const FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER: FSEventStreamCreateFlags = 0x0000_0002;
const FS_EVENT_STREAM_CREATE_FLAG_WATCH_ROOT: FSEventStreamCreateFlags = 0x0000_0004;
const FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS: FSEventStreamCreateFlags = 0x0000_0010;

const FLAG_MUST_SCAN_SUBDIRS: u32 = 0x0000_0001;
const FLAG_USER_DROPPED: u32 = 0x0000_0002;
const FLAG_KERNEL_DROPPED: u32 = 0x0000_0004;
const FLAG_EVENT_IDS_WRAPPED: u32 = 0x0000_0008;
const FLAG_HISTORY_DONE: u32 = 0x0000_0010;
const FLAG_ROOT_CHANGED: u32 = 0x0000_0020;
const FLAG_MOUNT: u32 = 0x0000_0040;
const FLAG_UNMOUNT: u32 = 0x0000_0080;
const FLAG_ITEM_CREATED: u32 = 0x0000_0100;
const FLAG_ITEM_REMOVED: u32 = 0x0000_0200;
const FLAG_ITEM_INODE_META_MOD: u32 = 0x0000_0400;
const FLAG_ITEM_RENAMED: u32 = 0x0000_0800;
const FLAG_ITEM_MODIFIED: u32 = 0x0000_1000;
const FLAG_ITEM_IS_DIR: u32 = 0x0002_0000;
const FLAG_ITEM_IS_HARDLINK: u32 = 0x0010_0000;
const FLAG_ITEM_IS_LAST_HARDLINK: u32 = 0x0020_0000;
const FLAG_ITEM_CLONED: u32 = 0x0040_0000;

const RESCAN_FLAGS: u32 = FLAG_MUST_SCAN_SUBDIRS
    | FLAG_USER_DROPPED
    | FLAG_KERNEL_DROPPED
    | FLAG_EVENT_IDS_WRAPPED
    | FLAG_ROOT_CHANGED
    | FLAG_MOUNT
    | FLAG_UNMOUNT;

const STREAM_LATENCY_SECS: CFTimeInterval = 0.02;

#[repr(C)]
struct FSEventStreamContext {
    version: CFIndex,
    info: *mut c_void,
    retain: Option<extern "C" fn(*const c_void) -> *const c_void>,
    release: Option<extern "C" fn(*const c_void)>,
    copy_description: Option<extern "C" fn(*const c_void) -> CFStringRef>,
}

type FSEventStreamCallback = extern "C" fn(
    stream_ref: ConstFSEventStreamRef,
    client_callback_info: *mut c_void,
    num_events: usize,
    event_paths: *mut c_void,
    event_flags: *const FSEventStreamEventFlags,
    event_ids: *const FSEventStreamEventId,
);

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFTypeArrayCallBacks: c_void;
    fn CFStringCreateWithBytes(
        alloc: CFAllocatorRef,
        bytes: *const u8,
        num_bytes: CFIndex,
        encoding: u32,
        is_external_representation: u8,
    ) -> CFStringRef;
    fn CFArrayCreate(
        alloc: CFAllocatorRef,
        values: *const *const c_void,
        num_values: CFIndex,
        callbacks: *const c_void,
    ) -> CFArrayRef;
    fn CFRelease(cf: *const c_void);
}

#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn FSEventStreamCreate(
        allocator: CFAllocatorRef,
        callback: FSEventStreamCallback,
        context: *mut FSEventStreamContext,
        paths_to_watch: CFArrayRef,
        since_when: FSEventStreamEventId,
        latency: CFTimeInterval,
        flags: FSEventStreamCreateFlags,
    ) -> FSEventStreamRef;
    fn FSEventStreamSetDispatchQueue(stream_ref: FSEventStreamRef, queue: DispatchQueue);
    fn FSEventStreamStart(stream_ref: FSEventStreamRef) -> u8;
    fn FSEventStreamStop(stream_ref: FSEventStreamRef);
    fn FSEventStreamInvalidate(stream_ref: FSEventStreamRef);
    fn FSEventStreamRelease(stream_ref: FSEventStreamRef);
}

unsafe extern "C" {
    fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> DispatchQueue;
}

struct SharedQueue(DispatchQueue);
// SAFETY: A serial GCD queue is thread-safe to pass to `FSEventStreamSetDispatchQueue`.
unsafe impl Send for SharedQueue {}
unsafe impl Sync for SharedQueue {}

fn shared_dispatch_queue() -> DispatchQueue {
    static QUEUE: OnceLock<SharedQueue> = OnceLock::new();
    QUEUE
        .get_or_init(|| {
            let label = CString::new("com.termlevel.fsevents").expect("static cstr");
            // SAFETY: `label` is a valid NUL-terminated string; NULL attr creates a serial queue.
            let q = unsafe { dispatch_queue_create(label.as_ptr(), ptr::null()) };
            assert!(!q.is_null(), "failed to create FSEvents dispatch queue");
            SharedQueue(q)
        })
        .0
}

type RootCallback = Arc<dyn Fn(&[WatchEvent]) + Send + Sync>;

struct StreamContext {
    root: PathBuf,
}

struct FsStreamHandle {
    stream: FSEventStreamRef,
}

// SAFETY: `FSEventStreamRef` is only mutated under the `STREAMS` mutex during start/stop.
unsafe impl Send for FsStreamHandle {}

impl FsStreamHandle {
    fn start(root: PathBuf) -> Result<Self, String> {
        let bytes = root.as_os_str().as_encoded_bytes();
        // SAFETY: `bytes` is valid for `bytes.len()` bytes; UTF-8 CFString creation.
        let cf_path = unsafe {
            CFStringCreateWithBytes(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as CFIndex,
                CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        if cf_path.is_null() {
            return Err("Could not encode directory path for FSEvents.".into());
        }
        let values = [cf_path];
        // SAFETY: `values` holds 1 valid CFStringRef and uses `kCFTypeArrayCallBacks`.
        let cf_array = unsafe {
            CFArrayCreate(
                ptr::null(),
                values.as_ptr(),
                1,
                &kCFTypeArrayCallBacks as *const c_void,
            )
        };
        // SAFETY: `cf_array` retained `cf_path`, so release our local ref.
        unsafe { CFRelease(cf_path) };
        if cf_array.is_null() {
            return Err("Could not allocate FSEvents path array.".into());
        }

        let ctx_ptr = Box::into_raw(Box::new(StreamContext { root }));
        let mut context = FSEventStreamContext {
            version: 0,
            info: ctx_ptr.cast::<c_void>(),
            retain: None,
            release: Some(release_context),
            copy_description: None,
        };
        let flags = FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS
            | FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER
            | FS_EVENT_STREAM_CREATE_FLAG_WATCH_ROOT;
        // SAFETY: all pointers are valid; `FSEventStreamCreate` copies `context` and retains `cf_array`.
        let stream = unsafe {
            FSEventStreamCreate(
                ptr::null(),
                fsevents_callback,
                &mut context,
                cf_array,
                FS_EVENT_STREAM_EVENT_ID_SINCE_NOW,
                STREAM_LATENCY_SECS,
                flags,
            )
        };
        // SAFETY: release local `cf_array` reference.
        unsafe { CFRelease(cf_array) };

        if stream.is_null() {
            // SAFETY: stream creation failed, so `release_context` will never be called.
            unsafe { drop(Box::from_raw(ctx_ptr)) };
            return Err("Could not create macOS FSEvents stream.".into());
        }

        let queue = shared_dispatch_queue();
        // SAFETY: `stream` and `queue` are valid; `FSEventStreamStart` activates delivery.
        unsafe {
            FSEventStreamSetDispatchQueue(stream, queue);
            if FSEventStreamStart(stream) == 0 {
                FSEventStreamInvalidate(stream);
                FSEventStreamRelease(stream);
                return Err("Could not start macOS FSEvents stream.".into());
            }
        }
        Ok(Self { stream })
    }
}

impl Drop for FsStreamHandle {
    fn drop(&mut self) {
        // SAFETY: Apple-documented teardown sequence on a dispatch-queue-scheduled stream.
        // `release_context` runs once all references (including any active callback) drain.
        unsafe {
            FSEventStreamStop(self.stream);
            FSEventStreamInvalidate(self.stream);
            FSEventStreamRelease(self.stream);
        }
    }
}

extern "C" fn release_context(info: *const c_void) {
    if !info.is_null() {
        // SAFETY: `info` was created via `Box::into_raw(Box::new(StreamContext { .. }))`.
        unsafe { drop(Box::from_raw(info as *mut StreamContext)) };
    }
}

extern "C" fn fsevents_callback(
    _stream_ref: ConstFSEventStreamRef,
    client_callback_info: *mut c_void,
    num_events: usize,
    event_paths: *mut c_void,
    event_flags: *const FSEventStreamEventFlags,
    _event_ids: *const FSEventStreamEventId,
) {
    if client_callback_info.is_null() || num_events == 0 || event_paths.is_null() {
        return;
    }
    // SAFETY: `client_callback_info` stays valid for the lifetime of the stream.
    let ctx = unsafe { &*(client_callback_info as *const StreamContext) };
    // SAFETY: without `UseCFTypes`, CoreServices passes `const char *const *` of length `num_events`.
    let paths_slice =
        unsafe { std::slice::from_raw_parts(event_paths as *const *const c_char, num_events) };
    // SAFETY: `event_flags` has length `num_events`.
    let flags_slice = unsafe { std::slice::from_raw_parts(event_flags, num_events) };

    let mut batch = Vec::with_capacity(num_events);
    for (&raw_path, &flags) in paths_slice.iter().zip(flags_slice.iter()) {
        if raw_path.is_null() || (flags & FLAG_HISTORY_DONE) != 0 {
            continue;
        }
        // SAFETY: CoreServices guarantees NUL-terminated filesystem paths.
        let cstr = unsafe { CStr::from_ptr(raw_path) };
        let path = PathBuf::from(OsStr::from_bytes(cstr.to_bytes()));

        // `flags == 0` (`kFSEventStreamEventFlagNone`) signals a coalesced directory-level
        // change in `path`; treat it as a rescan hint rather than dropping it as noise.
        if flags == 0 || (flags & RESCAN_FLAGS) != 0 {
            batch.push(WatchEvent {
                kind: WatchEventKind::Rescan,
                paths: vec![path],
                watch_retired: false,
            });
            continue;
        }

        let is_dir = (flags & FLAG_ITEM_IS_DIR) != 0;
        let kind = if (flags & FLAG_ITEM_RENAMED) != 0 {
            WatchEventKind::Rename
        } else if (flags & FLAG_ITEM_REMOVED) != 0 {
            WatchEventKind::Remove { is_dir }
        } else if (flags
            & (FLAG_ITEM_CREATED
                | FLAG_ITEM_CLONED
                | FLAG_ITEM_IS_HARDLINK
                | FLAG_ITEM_IS_LAST_HARDLINK))
            != 0
        {
            WatchEventKind::Create { is_dir }
        } else if (flags & FLAG_ITEM_MODIFIED) != 0 {
            WatchEventKind::Modified
        } else if (flags & FLAG_ITEM_INODE_META_MOD) != 0 {
            WatchEventKind::Metadata
        } else {
            // Pure FinderInfo / Xattr / ChangeOwner noise — drop immediately.
            continue;
        };

        batch.push(WatchEvent {
            kind,
            paths: vec![path],
            watch_retired: false,
        });
    }

    if batch.is_empty() {
        return;
    }

    let targets: Vec<RootCallback> = {
        let table = lock(dispatch_table());
        match table.roots.get(&ctx.root) {
            Some(subs) => subs
                .iter()
                .filter_map(|id| table.subscribers.get(id).cloned())
                .collect(),
            None => Vec::new(),
        }
    };
    for cb in targets {
        cb(&batch);
    }
}

#[derive(Default)]
struct RootDispatchTable {
    roots: HashMap<PathBuf, HashSet<u64>>,
    subscribers: HashMap<u64, RootCallback>,
}

#[derive(Default)]
struct RootStreams {
    active: HashMap<PathBuf, FsStreamHandle>,
}

static NEXT_ROOT_SUB: AtomicU64 = AtomicU64::new(1);
static ROOT_DISPATCH: OnceLock<Mutex<RootDispatchTable>> = OnceLock::new();
static ROOT_STREAMS: OnceLock<Mutex<RootStreams>> = OnceLock::new();

fn dispatch_table() -> &'static Mutex<RootDispatchTable> {
    ROOT_DISPATCH.get_or_init(Default::default)
}

fn root_streams() -> &'static Mutex<RootStreams> {
    ROOT_STREAMS.get_or_init(Default::default)
}

/// Returns `(active_fsevents_roots, active_fsevents_subscribers)`.
pub(crate) fn root_watcher_stats() -> (u32, u32) {
    let Some(mutex) = ROOT_DISPATCH.get() else {
        return (0, 0);
    };
    let table = lock(mutex);
    (table.roots.len() as u32, table.subscribers.len() as u32)
}

/// Shared recursive FSEvents subscription anchored at one canonical workspace root.
/// Lock ordering is strictly `ROOT_STREAMS` -> `ROOT_DISPATCH` (callbacks only read `ROOT_DISPATCH`).
#[derive(Default)]
pub(crate) struct RootWatcher {
    sub_id: Option<u64>,
    root: Option<PathBuf>,
}

impl RootWatcher {
    pub(crate) fn clear(&mut self) {
        let Some(sub_id) = self.sub_id.take() else {
            self.root = None;
            return;
        };
        let old_root = self.root.take();
        let retired = {
            let mut streams = lock(root_streams());
            let remove_stream = {
                let mut table = lock(dispatch_table());
                table.subscribers.remove(&sub_id);
                if let Some(root) = &old_root
                    && let Some(subs) = table.roots.get_mut(root)
                {
                    subs.remove(&sub_id);
                    if subs.is_empty() {
                        table.roots.remove(root);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if remove_stream {
                old_root.and_then(|root| streams.active.remove(&root))
            } else {
                None
            }
        };
        // Drop stream outside locks so teardown never deadlocks with an in-flight callback.
        drop(retired);
    }

    /// Attaches this watcher to `canonical_root` (reusing an existing stream if
    /// already active for the same root). Does NOT restart the stream if already attached.
    pub(crate) fn watch_root<F>(
        &mut self,
        canonical_root: &Path,
        make_handler: F,
    ) -> Result<(), String>
    where
        F: FnOnce() -> Box<dyn Fn(&[WatchEvent]) + Send + Sync + 'static>,
    {
        if self.root.as_deref() == Some(canonical_root) && self.sub_id.is_some() {
            return Ok(());
        }
        self.clear();

        let sub_id = NEXT_ROOT_SUB.fetch_add(1, Ordering::Relaxed);
        let root_buf = canonical_root.to_path_buf();
        let cb: RootCallback = Arc::from(make_handler());

        let mut streams = lock(root_streams());
        if !streams.active.contains_key(&root_buf) {
            let handle = FsStreamHandle::start(root_buf.clone())?;
            streams.active.insert(root_buf.clone(), handle);
        }
        {
            let mut table = lock(dispatch_table());
            table.subscribers.insert(sub_id, cb);
            table
                .roots
                .entry(root_buf.clone())
                .or_default()
                .insert(sub_id);
        }
        drop(streams);

        self.sub_id = Some(sub_id);
        self.root = Some(root_buf);
        Ok(())
    }
}

impl Drop for RootWatcher {
    fn drop(&mut self) {
        self.clear();
    }
}
