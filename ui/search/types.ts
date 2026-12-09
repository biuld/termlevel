import type {
  FileSymbolSpan, PathMatch, PathSearchOptions, PathSearchResults, PathSearchStreamChunk,
  SearchMatch, SearchOptions, SearchResults, SearchStreamChunk,
  SymbolMatch, SymbolSearchOptions, SymbolSearchStreamChunk, TerminalStatusInfo,
} from "termlevel/native";
import type { IconName } from "../shared/icons";
import type { GroupColor } from "../shared/theme";

export type {
  FileSymbolSpan, PathMatch, PathSearchOptions, PathSearchResults, PathSearchStreamChunk,
  SearchMatch, SearchOptions, SearchRange, SearchResults, SearchStreamChunk,
  SymbolMatch, SymbolSearchOptions, SymbolSearchStreamChunk, TerminalStatusInfo,
} from "termlevel/native";

export type SearchScopeTab = "all" | "terminals" | "files" | "symbols" | "text" | "output" | "actions";

export type { SearchActionItem, SearchActionMatch } from "./actions";
export type { SearchHistoryEntry, SearchHistoryStore } from "./history";

export interface SymbolSearchResults {
  matches: SymbolMatch[];
  scanned: number;
  truncated: boolean;
  timedOut: boolean;
}

export type SearchHostState = "connected" | "connecting" | "disconnected" | "error";

/** Host tab descriptor passed into the search view. */
export interface SearchHostOption {
  id: string;
  label: string;
  isLocal: boolean;
  state: SearchHostState;
  daemonStale?: boolean;
  icon?: IconName;
  target?: string;
}

/** Selectable root directory scope within a host (Group root, repo, or terminal cwd). */
export interface SearchDirectoryScope {
  id: string;
  kind: "group" | "repo" | "terminal-cwd";
  label: string;
  detail?: string;
  root: string;
  groupId?: string;
}

/** One recently opened file in the current scope for empty-query navigation. */
export interface RecentFileHit {
  path: string;
  groupId?: string;
}

/** Handle for cancelling an in-flight stream or path query. */
export interface CancelableHandle {
  cancel(): void;
}

/** Text and path search for the search panel. Preview and tests supply a fixture. */
export interface SearchTransport {
  query(root: string, query: string, options: SearchOptions): Promise<SearchResults>;
  queryStream?(
    root: string,
    query: string,
    options: SearchOptions,
    handlers: {
      onChunk: (chunk: SearchStreamChunk) => void;
      onError: (error: string) => void;
    },
  ): CancelableHandle;
  queryPaths?(root: string, query: string, options: PathSearchOptions): Promise<PathSearchResults>;
  queryPathsCancelable?(
    root: string,
    query: string,
    options: PathSearchOptions,
  ): { promise: Promise<PathSearchResults>; cancel(): void };
  queryPathsStream?(
    root: string,
    query: string,
    options: PathSearchOptions,
    handlers: {
      onChunk: (chunk: PathSearchStreamChunk) => void;
      onError: (error: string) => void;
    },
  ): CancelableHandle;
  querySymbolsStream?(
    root: string,
    query: string,
    options: SymbolSearchOptions,
    handlers: {
      onChunk: (chunk: SymbolSearchStreamChunk) => void;
      onError: (error: string) => void;
    },
  ): CancelableHandle;
  fileSymbols?(root: string, path: string): Promise<FileSymbolSpan[]>;
}

/** Preview data loader used when the search view widens past the dual-pane threshold. */
export interface SearchPreviewSnippet {
  lines: string[];
  startLine: number;
  binary?: boolean;
  truncated?: boolean;
}

export interface SearchPreviewDirEntry {
  name: string;
  kind: string;
  hidden: boolean;
}

export interface SearchPreviewTransport {
  readSnippet(root: string, path: string, line?: number): Promise<SearchPreviewSnippet>;
  listDir(root: string, path: string): Promise<SearchPreviewDirEntry[]>;
}

/** One open terminal in the Search Everywhere result list. */
export interface TerminalHit {
  id: string;
  title: string;
  group: string;
  cwd: string;
  host?: string;
  hostId?: string;
  groupColor?: GroupColor;
  pinned?: boolean;
  status?: TerminalStatusInfo;
}

export type { OutputMatch, OutputResults } from "termlevel/native";

export interface OutputTransport {
  query(query: string, hostId?: string): Promise<import("termlevel/native").OutputResults>;
  cancel(hostId?: string): void;
  open(hit: import("termlevel/native").OutputMatch): Promise<void>;
}

/** Serializable in-memory handoff state between the floating panel and a Group Search Tab. */
export interface SearchHandoffState {
  hostId: string;
  scopeId?: string;
  tab: SearchScopeTab;
  query: string;
  options: SearchOptions;
  includeGlobsText?: string;
  excludeGlobsText?: string;
}
