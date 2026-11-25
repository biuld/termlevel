import type { SearchOptions, SearchResults } from "termlevel/native";

export type { SearchMatch, SearchOptions, SearchRange, SearchResults } from "termlevel/native";

/** Text search for the search panel. Preview and tests supply a fixture. */
export interface SearchTransport {
  query(root: string, query: string, options: SearchOptions): Promise<SearchResults>;
}

/** One open terminal in the Search Everywhere result list. */
export interface TerminalHit {
  id: string;
  title: string;
  /** Group and working directory, as one line. */
  detail: string;
  /** working, blocked, done, error or the session state behind the dot. */
  state: string;
  /** Presence-dot color from the theme. */
  color: string;
}
