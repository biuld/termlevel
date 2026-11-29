/**
 * Centralized per-host transport cache for Files, Git, and Search.
 *
 * When a caller passes the default native singleton transport (`nativeFileTransport`,
 * `nativeGit`, `nativeSearch`), remote host IDs automatically resolve to cached
 * host-scoped native transports. Injected test/preview transports pass through
 * untouched so headless fixtures stay isolated.
 */

import { createNativeFileTransport, nativeFileTransport } from "../files/native-files";
import type { FilesTransport } from "../files/types";
import type { GitTransport } from "../git/git-types";
import { createNativeGit, nativeGit } from "../git/native-git";
import { createNativeSearch, nativeSearch } from "../search/native-search";
import type { SearchTransport } from "../search/types";
import { remoteHostId } from "./identity";

export interface HostTransportDefaults {
  files?: FilesTransport;
  git?: GitTransport;
  search?: SearchTransport;
}

export interface HostTransportRegistry {
  filesFor(hostId?: string | null): FilesTransport | undefined;
  gitFor(hostId?: string | null): GitTransport | undefined;
  searchFor(hostId?: string | null): SearchTransport | undefined;
}

export function createHostTransportRegistry(
  defaults: HostTransportDefaults = {},
): HostTransportRegistry {
  const remoteFiles = new Map<string, FilesTransport>();
  const remoteGit = new Map<string, GitTransport>();
  const remoteSearch = new Map<string, SearchTransport>();

  function filesFor(hostId?: string | null): FilesTransport | undefined {
    const base = defaults.files;
    if (!base) return undefined;
    const remote = remoteHostId(hostId);
    if (base === nativeFileTransport && remote) {
      let cached = remoteFiles.get(remote);
      if (!cached) {
        cached = createNativeFileTransport(remote);
        remoteFiles.set(remote, cached);
      }
      return cached;
    }
    return base;
  }

  function gitFor(hostId?: string | null): GitTransport | undefined {
    const base = defaults.git;
    if (!base) return undefined;
    const remote = remoteHostId(hostId);
    if (base === nativeGit && remote) {
      let cached = remoteGit.get(remote);
      if (!cached) {
        cached = createNativeGit(remote);
        remoteGit.set(remote, cached);
      }
      return cached;
    }
    return base;
  }

  function searchFor(hostId?: string | null): SearchTransport | undefined {
    const base = defaults.search;
    if (!base) return undefined;
    const remote = remoteHostId(hostId);
    if (base === nativeSearch && remote) {
      let cached = remoteSearch.get(remote);
      if (!cached) {
        cached = createNativeSearch(remote);
        remoteSearch.set(remote, cached);
      }
      return cached;
    }
    return base;
  }

  return { filesFor, gitFor, searchFor };
}
