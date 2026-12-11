use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::Command,
};

const VERSION: &str = "1.1.0";

const MACOS_ARCHIVE: &str = "ghostty-vt-1.1.0.xcframework.zip";
const MACOS_URL: &str =
    "https://release.files.ghostty.org/libghostty-vt/1.1.0/ghostty-vt-1.1.0.xcframework.zip";
const MACOS_SHA256: &str = "b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a";
const MACOS_MEMBER: &str = "ghostty-vt.xcframework/macos-arm64_x86_64/libghostty-vt.a";

const LINUX_SRC_ARCHIVE: &str = "libghostty-vt-1.1.0.tar.gz";
const LINUX_SRC_URL: &str =
    "https://release.files.ghostty.org/libghostty-vt/1.1.0/libghostty-vt-1.1.0.tar.gz";
const LINUX_SRC_SHA256: &str = "e6bc7f1299b57c74c61fbf8d8a05cc102974d0a848731dae568bb7a362eee570";

const LINUX_DEPS_ARCHIVE: &str = "libghostty-vt-1.1.0-deps.tar.gz";
const LINUX_DEPS_URL: &str =
    "https://release.files.ghostty.org/libghostty-vt/1.1.0/libghostty-vt-1.1.0-deps.tar.gz";
const LINUX_DEPS_SHA256: &str = "a4165a3ad16193a0740eb77d1b1379d43cfd90f42d42a89bf74ce21794eb5ac8";

fn run(command: &mut Command) {
    let status = command
        .status()
        .unwrap_or_else(|e| panic!("failed to run {command:?}: {e}"));
    assert!(status.success(), "command failed: {command:?}");
}

fn digest(path: &Path) -> io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buf = [0; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    let mut hex = String::with_capacity(64);
    for byte in hash.finalize() {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

fn is_offline() -> bool {
    ["GHOSTTY_VT_OFFLINE", "CARGO_NET_OFFLINE"]
        .iter()
        .any(|key| env::var(key).is_ok_and(|value| value == "1" || value == "true"))
}

fn curl_program() -> &'static str {
    if Path::new("/usr/bin/curl").is_file() {
        "/usr/bin/curl"
    } else {
        "curl"
    }
}

fn resolve_verified_archive(
    out: &Path,
    env_var: &str,
    filename: &str,
    url: &str,
    expected_sha256: &str,
) -> PathBuf {
    let archive = if let Some(path) = env::var_os(env_var) {
        let path = PathBuf::from(path);
        println!("cargo:rerun-if-changed={}", path.display());
        path
    } else {
        let path = out.join(filename);
        if !path.exists() {
            assert!(
                !is_offline(),
                "libghostty-vt archive {filename} is not cached; set {env_var} for offline builds"
            );
            let temporary = out.join(format!("{filename}.download"));
            let _ = fs::remove_file(&temporary);
            run(Command::new(curl_program())
                .args([
                    "--fail",
                    "--location",
                    "--proto",
                    "=https",
                    "--proto-redir",
                    "=https",
                    "--connect-timeout",
                    "15",
                    "--max-time",
                    "300",
                    "--retry",
                    "2",
                    "--output",
                ])
                .arg(&temporary)
                .arg(url));
            let actual = digest(&temporary).expect("read downloaded archive");
            if actual != expected_sha256 {
                let _ = fs::remove_file(&temporary);
                panic!(
                    "libghostty-vt archive {filename} SHA256 mismatch: expected {expected_sha256}, got {actual}"
                );
            }
            fs::rename(temporary, &path).expect("cache verified archive");
        }
        path
    };
    let actual = digest(&archive).unwrap_or_else(|e| panic!("read {}: {e}", archive.display()));
    assert_eq!(
        actual,
        expected_sha256,
        "libghostty-vt archive SHA256 mismatch: {}",
        archive.display()
    );
    archive
}

fn link_static_library(lib_dir: &Path) {
    let archive = lib_dir.join("libghostty-vt.a");
    assert!(
        archive.is_file(),
        "expected static library at {}",
        archive.display()
    );
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    println!("cargo:rustc-link-lib=static=ghostty-vt");
    println!(
        "cargo:include={}/include",
        env::var("CARGO_MANIFEST_DIR").unwrap()
    );
    println!("cargo:version={VERSION}");
}

fn build_macos(target: &str, out: &Path) {
    let arch = match target {
        "aarch64-apple-darwin" => "arm64",
        "x86_64-apple-darwin" => "x86_64",
        _ => unreachable!(),
    };
    assert!(
        env::var("HOST").unwrap().ends_with("apple-darwin"),
        "prebuilt extraction requires a macOS host with Xcode command line tools"
    );
    let archive = resolve_verified_archive(
        out,
        "GHOSTTY_VT_ARCHIVE",
        MACOS_ARCHIVE,
        MACOS_URL,
        MACOS_SHA256,
    );

    // Extract only the pinned library member, never arbitrary zip paths.
    let universal = out.join("universal");
    let native = out.join(arch);
    fs::create_dir_all(&universal).unwrap();
    fs::create_dir_all(&native).unwrap();
    run(Command::new("/usr/bin/unzip")
        .args(["-q", "-o", "-j"])
        .arg(&archive)
        .arg(MACOS_MEMBER)
        .arg("-d")
        .arg(&universal));
    let library = native.join("libghostty-vt.a");
    run(Command::new("/usr/bin/xcrun")
        .arg("lipo")
        .arg(universal.join("libghostty-vt.a"))
        .args(["-thin", arch, "-output"])
        .arg(&library));
    run(Command::new("/usr/bin/xcrun").arg("ranlib").arg(&library));
    link_static_library(&native);
}

fn default_linux_zig_target(target: &str) -> &'static str {
    match target {
        "x86_64-unknown-linux-gnu" => "x86_64-linux-gnu",
        "aarch64-unknown-linux-gnu" => "aarch64-linux-gnu",
        "x86_64-unknown-linux-musl" => "x86_64-linux-musl",
        "aarch64-unknown-linux-musl" => "aarch64-linux-musl",
        _ => unreachable!(),
    }
}

fn build_linux(target: &str, out: &Path) {
    if let Some(lib_dir) = env::var_os("GHOSTTY_VT_LIB_DIR") {
        let lib_dir = PathBuf::from(lib_dir);
        println!(
            "cargo:rerun-if-changed={}",
            lib_dir.join("libghostty-vt.a").display()
        );
        link_static_library(&lib_dir);
        return;
    }

    let zig_target = env::var("GHOSTTY_VT_ZIG_TARGET")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| default_linux_zig_target(target).to_owned());

    let src_archive = resolve_verified_archive(
        out,
        "GHOSTTY_VT_ARCHIVE",
        LINUX_SRC_ARCHIVE,
        LINUX_SRC_URL,
        LINUX_SRC_SHA256,
    );
    let deps_archive = resolve_verified_archive(
        out,
        "GHOSTTY_VT_DEPS_ARCHIVE",
        LINUX_DEPS_ARCHIVE,
        LINUX_DEPS_URL,
        LINUX_DEPS_SHA256,
    );

    let install_dir = out.join(format!("linux-{zig_target}"));
    let lib_dir = install_dir.join("lib");
    let stamp_path = install_dir.join(".termlevel-build-stamp");
    let expected_stamp =
        format!("{VERSION}\n{zig_target}\n{LINUX_SRC_SHA256}\n{LINUX_DEPS_SHA256}\n");
    if lib_dir.join("libghostty-vt.a").is_file()
        && fs::read_to_string(&stamp_path).ok().as_deref() == Some(expected_stamp.as_str())
    {
        link_static_library(&lib_dir);
        return;
    }

    let extract_root = out.join("linux-source");
    let src_dir = extract_root.join(format!("libghostty-vt-{VERSION}"));
    let deps_dir = extract_root.join(format!("libghostty-vt-{VERSION}-deps"));
    let _ = fs::remove_dir_all(&extract_root);
    fs::create_dir_all(&extract_root).unwrap();

    run(Command::new("tar")
        .args(["-xzf"])
        .arg(&src_archive)
        .arg("-C")
        .arg(&extract_root));
    run(Command::new("tar")
        .args(["-xzf"])
        .arg(&deps_archive)
        .arg("-C")
        .arg(&extract_root));

    assert!(
        src_dir.is_dir(),
        "expected unpacked source directory at {}",
        src_dir.display()
    );
    assert!(
        deps_dir.is_dir(),
        "expected unpacked deps directory at {}",
        deps_dir.display()
    );

    // Ghostty's Zig 0.17 offline build requires a fresh, empty global cache dir.
    let zig_global_cache = out.join("zig-global-cache");
    let zig_local_cache = out.join("zig-local-cache");
    let _ = fs::remove_dir_all(&zig_global_cache);
    let _ = fs::remove_dir_all(&zig_local_cache);
    let _ = fs::remove_dir_all(&install_dir);
    fs::create_dir_all(&zig_global_cache).unwrap();
    fs::create_dir_all(&zig_local_cache).unwrap();

    let zig = env::var("GHOSTTY_VT_ZIG")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            env::var("ZIG")
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .or_else(|| {
            let bundled =
                PathBuf::from(env::var_os("CARGO_MANIFEST_DIR")?).join("../../.tools/zig/zig");
            bundled
                .is_file()
                .then(|| bundled.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| "zig".to_owned());

    // Prevent Ghostty's build.zig from walking up out of OUT_DIR into the host
    // repository's .git directory, where unrelated release tags (e.g. v0.2.0)
    // cause Ghostty's Config.init to panic on version mismatch.
    let git_ceiling = extract_root
        .canonicalize()
        .unwrap_or_else(|_| extract_root.clone());

    let status = Command::new(&zig)
        .current_dir(&src_dir)
        .env("ZIG_GLOBAL_CACHE_DIR", &zig_global_cache)
        .env("ZIG_LOCAL_CACHE_DIR", &zig_local_cache)
        .env("GIT_CEILING_DIRECTORIES", &git_ceiling)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_INDEX_FILE")
        .arg("build")
        .arg("--prefix")
        .arg(&install_dir)
        .arg("--system")
        .arg(&deps_dir)
        .arg("-Doptimize=ReleaseFast")
        .arg("-Dcpu=baseline")
        .arg(format!("-Dtarget={zig_target}"))
        .status()
        .unwrap_or_else(|e| {
            panic!(
                "failed to run `{zig} build` for libghostty-vt {VERSION} ({zig_target}): {e}. \
                 Install Zig 0.17.x (or set GHOSTTY_VT_ZIG / GHOSTTY_VT_LIB_DIR)."
            )
        });
    assert!(
        status.success(),
        "`{zig} build` failed for libghostty-vt {VERSION} ({zig_target}); \
         libghostty-vt {VERSION} requires Zig 0.17.x"
    );

    fs::write(&stamp_path, expected_stamp).expect("write libghostty-vt build stamp");
    link_static_library(&lib_dir);
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    for key in [
        "GHOSTTY_VT_ARCHIVE",
        "GHOSTTY_VT_DEPS_ARCHIVE",
        "GHOSTTY_VT_LIB_DIR",
        "GHOSTTY_VT_OFFLINE",
        "CARGO_NET_OFFLINE",
        "GHOSTTY_VT_ZIG",
        "ZIG",
        "GHOSTTY_VT_ZIG_TARGET",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    let target = env::var("TARGET").unwrap();
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    match target.as_str() {
        "aarch64-apple-darwin" | "x86_64-apple-darwin" => build_macos(&target, &out),
        "x86_64-unknown-linux-gnu"
        | "aarch64-unknown-linux-gnu"
        | "x86_64-unknown-linux-musl"
        | "aarch64-unknown-linux-musl" => build_linux(&target, &out),
        _ => panic!(
            "unsupported target {target}: supported targets are macOS (arm64/x86_64) and Linux (x86_64/aarch64 gnu/musl)"
        ),
    }
}
