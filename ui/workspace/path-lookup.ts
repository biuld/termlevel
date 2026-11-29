import { signal, untracked } from "nsh";
import type { DirectoryListing, FileEntry, FilesTransport } from "../files/types";
import { hostHomeDir } from "../hosts";
import { errorMessage } from "../shared/format";
import {
  filterDirectoryEntries,
  joinHostPath,
  parsePathQuery,
  scoreSmartMatch,
  type FallbackDirectoryListing,
  type ParsedPathQuery,
} from "./path-matcher";

export type PathFilesTransport = Pick<FilesTransport, "homeDir" | "listAbsolute">;

const MAX_FALLBACK_PARENTS = 3;

export interface PathLookupState {
  home: string;
  loading: boolean;
  entries: FileEntry[];
  fallbackListings: FallbackDirectoryListing[];
  unreadable: string | null;
  liveAvailable: boolean;
}

const EMPTY_LOOKUP: PathLookupState = {
  home: "",
  loading: false,
  entries: [],
  fallbackListings: [],
  unreadable: null,
  liveAvailable: false,
};

/**
 * Host-aware cached directory lookup backing smart path matching in `GroupPathDialog`.
 * Caches resolved home directories and `listAbsolute` results per `(hostId, dir)` for
 * the lifetime of the open dialog so incremental typing never spams local or SSH RPCs.
 */
export function createPathLookup() {
  const state = signal<PathLookupState>(EMPTY_LOOKUP);
  const homeCache = new Map<string, string>();
  const dirCache = new Map<string, DirectoryListing>();
  let requestSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function reset() {
    clearTimer();
    requestSeq += 1;
    homeCache.clear();
    dirCache.clear();
    state.set(EMPTY_LOOKUP);
  }

  function cachedHomeFor(hostId: string): string {
    return homeCache.get(hostId) ?? hostHomeDir(hostId) ?? "";
  }

  async function resolveHome(hostId: string, transport: PathFilesTransport): Promise<string> {
    const cached = homeCache.get(hostId);
    if (cached) return cached;
    const syncHome = hostHomeDir(hostId);
    if (hostId === "local" && syncHome) {
      homeCache.set(hostId, syncHome);
      return syncHome;
    }
    if (transport.homeDir) {
      try {
        const fetched = (await transport.homeDir()).trim();
        if (fetched) {
          homeCache.set(hostId, fetched);
          return fetched;
        }
      } catch {
        // Fall through to cached hostHomeDir when homeDir RPC is unavailable.
      }
    }
    if (syncHome) {
      homeCache.set(hostId, syncHome);
      return syncHome;
    }
    return "";
  }

  async function fetchDir(
    hostId: string,
    dir: string,
    transport: PathFilesTransport,
  ): Promise<{ listing: DirectoryListing | null; error: string | null }> {
    const key = `${hostId}\0${dir}`;
    const cached = dirCache.get(key);
    if (cached) return { listing: cached, error: cached.unreadable ?? null };
    if (!transport.listAbsolute) {
      return { listing: null, error: "Folder matching is unavailable." };
    }
    try {
      const listing = await transport.listAbsolute(dir);
      if (!listing.unreadable) {
        dirCache.set(key, listing);
        return { listing, error: null };
      }
      return { listing, error: listing.unreadable };
    } catch (err) {
      return { listing: null, error: errorMessage(err, "Folder is unavailable.") };
    }
  }

  async function resolveFallback(
    hostId: string,
    parsed: ParsedPathQuery,
    transport: PathFilesTransport,
    includeHidden: boolean,
  ): Promise<FallbackDirectoryListing[]> {
    const fb = parsed.fallback;
    if (!fb) return [];
    const grand = await fetchDir(hostId, fb.grandparentDir, transport);
    if (!grand.listing || grand.error) return [];
    const parentDirs = filterDirectoryEntries(
      grand.listing.entries,
      includeHidden || fb.parentQuery.startsWith("."),
    );
    const rankedParents = parentDirs
      .map((entry) => {
        const hit = scoreSmartMatch(entry.name, fb.parentQuery);
        return hit ? { entry, score: hit.score, ranges: hit.ranges } : null;
      })
      .filter((item): item is { entry: FileEntry; score: number; ranges: { start: number; end: number }[] } => item !== null)
      .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
      .slice(0, MAX_FALLBACK_PARENTS);

    if (rankedParents.length === 0) return [];
    const childResults: Array<FallbackDirectoryListing | null> = await Promise.all(
      rankedParents.map(async ({ entry, ranges }): Promise<FallbackDirectoryListing | null> => {
        const parentPath = joinHostPath(fb.grandparentDir, entry.name);
        const child = await fetchDir(hostId, parentPath, transport);
        if (!child.listing || child.error) return null;
        return {
          parentPath,
          parentName: entry.name,
          parentRanges: ranges,
          entries: child.listing.entries,
        };
      }),
    );
    return childResults.filter((item): item is FallbackDirectoryListing => item !== null);
  }

  function query(options: {
    open: boolean;
    hostId: string;
    rawInput: string;
    liveEnabled: boolean;
    showHidden: boolean;
    transport: PathFilesTransport | undefined;
  }) {
    clearTimer();
    const { open, hostId, rawInput, liveEnabled, showHidden, transport } = options;
    if (!open) return;

    const initialHome = cachedHomeFor(hostId);
    if (!liveEnabled || !transport?.listAbsolute) {
      requestSeq += 1;
      state.set({
        home: initialHome,
        loading: false,
        entries: [],
        fallbackListings: [],
        unreadable: null,
        liveAvailable: false,
      });
      return;
    }

    const parsedNow = parsePathQuery(rawInput, initialHome);
    if (parsedNow.parentDir) {
      const cacheKey = `${hostId}\0${parsedNow.parentDir}`;
      const hit = dirCache.get(cacheKey);
      if (hit && initialHome) {
        requestSeq += 1;
        state.set({
          home: initialHome,
          loading: false,
          entries: hit.entries,
          fallbackListings: [],
          unreadable: hit.unreadable ?? null,
          liveAvailable: true,
        });
        return;
      }
    }

    const seq = ++requestSeq;
    const isRemote = hostId !== "local";
    const immediate = parsedNow.mode === "empty" || parsedNow.hasTrailingSlash;
    const delayMs = immediate ? 0 : isRemote ? 90 : 35;

    const prev = untracked(() => state());
    state.set({
      home: initialHome || prev.home,
      loading: true,
      entries: prev.entries,
      fallbackListings: prev.fallbackListings,
      unreadable: null,
      liveAvailable: true,
    });

    const run = async () => {
      const home = await resolveHome(hostId, transport);
      if (seq !== requestSeq) return;
      const parsed = parsePathQuery(rawInput, home);
      if (!parsed.parentDir) {
        state.set({
          home,
          loading: false,
          entries: [],
          fallbackListings: [],
          unreadable: null,
          liveAvailable: true,
        });
        return;
      }

      const direct = await fetchDir(hostId, parsed.parentDir, transport);
      if (seq !== requestSeq) return;

      if (direct.listing && !direct.error) {
        state.set({
          home,
          loading: false,
          entries: direct.listing.entries,
          fallbackListings: [],
          unreadable: null,
          liveAvailable: true,
        });
        return;
      }

      // Direct parent does not exist: attempt bounded multi-segment fuzzy resolution.
      if (parsed.fallback) {
        const fallbackListings = await resolveFallback(hostId, parsed, transport, showHidden);
        if (seq !== requestSeq) return;
        if (fallbackListings.length > 0) {
          state.set({
            home,
            loading: false,
            entries: [],
            fallbackListings,
            unreadable: null,
            liveAvailable: true,
          });
          return;
        }
      }

      state.set({
        home,
        loading: false,
        entries: [],
        fallbackListings: [],
        unreadable: direct.error,
        liveAvailable: true,
      });
    };

    if (delayMs === 0) {
      void run();
    } else {
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void run();
      }, delayMs);
    }
  }

  return {
    state,
    query,
    reset,
    dispose: clearTimer,
  };
}
