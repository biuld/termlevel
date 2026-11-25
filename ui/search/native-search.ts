import { Search } from "termlevel/native";
import type { SearchTransport } from "./types";

/** Real disk search. Importing this module runs nothing. */
export const nativeSearch: SearchTransport = {
  query: (root, query, options) => Search.query(root, query, options),
};
