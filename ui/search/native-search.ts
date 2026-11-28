import { Search } from "termlevel/native";
import type { SearchTransport } from "./types";

/** Create a host-scoped native `SearchTransport` backed by `termleveld` gRPC. */
export function createNativeSearch(hostId?: string | null): SearchTransport {
  const host = hostId && hostId !== "local" ? hostId : null;
  return {
    query: (root, query, options) => Search.query(root, query, options, host),
    queryPaths: (root, query, options) => Search.queryPaths(root, query, options, host),
  };
}

/** Real local disk search. Importing this module runs nothing. */
export const nativeSearch: SearchTransport = createNativeSearch();
