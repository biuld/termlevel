import type { SearchOptions, SearchResults } from "termlevel/native";

export type { SearchMatch, SearchOptions, SearchRange, SearchResults } from "termlevel/native";

/** Text search for the search panel. Preview and tests supply a fixture. */
export interface SearchTransport {
  query(root: string, query: string, options: SearchOptions): Promise<SearchResults>;
}
