import type {
  PathMatch, PathSearchOptions, PathSearchResults,
  SearchOptions, SearchResults, TerminalStatusInfo,
} from "termlevel/native";
import type { GroupColor } from "../shared/theme";

export type {
  PathMatch, PathSearchOptions, PathSearchResults,
  SearchMatch, SearchOptions, SearchRange, SearchResults,
} from "termlevel/native";

/** Text and path search for the search panel. Preview and tests supply a fixture. */
export interface SearchTransport {
  query(root: string, query: string, options: SearchOptions): Promise<SearchResults>;
  queryPaths?(root: string, query: string, options: PathSearchOptions): Promise<PathSearchResults>;
}

/** One open terminal in the Search Everywhere result list. */
export interface TerminalHit {
  id: string;
  title: string;
  group: string;
  cwd: string;
  host?: string;
  groupColor?: GroupColor;
  pinned?: boolean;
  status?: TerminalStatusInfo;
}

export type { OutputMatch, OutputResults } from "termlevel/native";

export interface OutputTransport {
  query(query: string): Promise<import("termlevel/native").OutputResults>;
  cancel(): void;
  open(hit: import("termlevel/native").OutputMatch): Promise<void>;
}
