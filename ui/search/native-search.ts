import { Search } from "termlevel/native";
import type { FilesTransport } from "../files/types";
import type { SearchPreviewTransport, SearchTransport } from "./types";

const PREVIEW_CONTEXT_BEFORE = 14;
const PREVIEW_MAX_LINES = 48;
const PREVIEW_MAX_BYTES = 24 * 1024;

/** Create a host-scoped native `SearchTransport` backed by `termleveld` gRPC. */
export function createNativeSearch(hostId?: string | null): SearchTransport {
  const host = hostId && hostId !== "local" ? hostId : null;
  return {
    query: (root, query, options) => Search.query(root, query, options, host),
    queryStream: (root, query, options, handlers) => {
      const id = Search.startStream(root, query, options, host);
      let cancelled = false;
      void (async () => {
        try {
          while (!cancelled) {
            const chunk = await Search.nextStreamChunk(id);
            if (cancelled) break;
            handlers.onChunk(chunk);
            if (chunk.done) break;
          }
        } catch (failure: unknown) {
          if (!cancelled) {
            handlers.onError(failure instanceof Error ? failure.message : String(failure));
          }
        }
      })();
      return {
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          Search.cancelStream(id);
        },
      };
    },
    queryPaths: (root, query, options) => Search.queryPaths(root, query, options, host),
    queryPathsCancelable: (root, query, options) => {
      const id = Search.startPathQuery(root, query, options, host);
      let cancelled = false;
      return {
        promise: Search.awaitPathQuery(id),
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          Search.cancelPathQuery(id);
        },
      };
    },
    queryPathsStream: (root, query, options, handlers) => {
      const id = Search.startPathStream(root, query, options, host);
      let cancelled = false;
      void (async () => {
        try {
          while (!cancelled) {
            const chunk = await Search.nextPathStreamChunk(id);
            if (cancelled) break;
            handlers.onChunk(chunk);
            if (chunk.done) break;
          }
        } catch (failure: unknown) {
          if (!cancelled) {
            handlers.onError(failure instanceof Error ? failure.message : String(failure));
          }
        }
      })();
      return {
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          Search.cancelPathStream(id);
        },
      };
    },
    querySymbolsStream: (root, query, options, handlers) => {
      const id = Search.startSymbolStream(root, query, options, host);
      let cancelled = false;
      void (async () => {
        try {
          while (!cancelled) {
            const chunk = await Search.nextSymbolStreamChunk(id);
            if (cancelled) break;
            handlers.onChunk(chunk);
            if (chunk.done) break;
          }
        } catch (failure: unknown) {
          if (!cancelled) {
            handlers.onError(failure instanceof Error ? failure.message : String(failure));
          }
        }
      })();
      return {
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          Search.cancelSymbolStream(id);
        },
      };
    },
    fileSymbols: (root, path) => Search.fileSymbols(root, path, host),
  };
}

/** Real local disk search. Importing this module runs nothing. */
export const nativeSearch: SearchTransport = createNativeSearch();

/** Adapts a host-scoped `FilesTransport` for bounded read-only search previews. */
export function createSearchPreviewTransport(
  files: Pick<FilesTransport, "list" | "read" | "readRange">,
): SearchPreviewTransport {
  return {
    readSnippet: async (root, path, line) => {
      if (files.readRange && (!line || line <= 60)) {
        const range = await files.readRange(root, path, 0, PREVIEW_MAX_BYTES);
        if (range.binary) return { lines: [], startLine: 1, binary: true };
        const all = range.text.replace(/\r\n/g, "\n").split("\n");
        const start = line ? Math.max(1, line - PREVIEW_CONTEXT_BEFORE) : 1;
        // If long lines caused the 24 KiB window to end before the target line,
        // fall back to full bounded read instead of rendering an empty preview.
        if (!line || range.eof || all.length >= line) {
          const slice = all.slice(start - 1, start - 1 + PREVIEW_MAX_LINES);
          return {
            lines: slice,
            startLine: start,
            truncated: !range.eof || all.length > start - 1 + PREVIEW_MAX_LINES,
          };
        }
      }
      const doc = await files.read(root, path);
      if (doc.binary) return { lines: [], startLine: 1, binary: true };
      const all = doc.text.replace(/\r\n/g, "\n").split("\n");
      const start = line ? Math.max(1, line - PREVIEW_CONTEXT_BEFORE) : 1;
      const slice = all.slice(start - 1, start - 1 + PREVIEW_MAX_LINES);
      return {
        lines: slice,
        startLine: start,
        truncated: doc.truncated || all.length > start - 1 + PREVIEW_MAX_LINES,
      };
    },
    listDir: async (root, path) => {
      const listing = await files.list(root, path);
      return listing.entries.slice(0, 40).map((entry) => ({
        name: entry.name,
        kind: entry.kind,
        hidden: entry.hidden,
      }));
    },
  };
}
