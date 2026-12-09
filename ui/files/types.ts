/** One listed name. `kind` is directory, file, symlink or other. */
export interface FileEntry {
  name: string;
  kind: string;
  hidden: boolean;
}

export interface DirectoryListing {
  entries: FileEntry[];
  truncated: boolean;
  unreadable?: string | null;
}

export interface FileText {
  text: string;
  binary: boolean;
  truncated: boolean;
  lossy: boolean;
  bytes: number;
  modifiedMs: number;
}

export interface WatchNote {
  directory: string;
  message: string;
}

export interface FileStat {
  exists: boolean;
  kind: string;
  bytes: number;
  modifiedMs: number;
  readonly: boolean;
}

export interface FileRangeText {
  text: string;
  offset: number;
  nextOffset: number;
  totalBytes: number;
  modifiedMs: number;
  binary: boolean;
  eof: boolean;
}

/** Disk access for the file view. Preview and tests supply a fixture. */
export interface FilesTransport {
  /** True when backed by a remote `termleveld` (hides local-only macOS Finder/Default App/Trash actions). */
  remote?: boolean;
  /** Owning host ID (`"local"` or remote host ID) for host-scoped file transfers. */
  hostId?: string;
  homeDir?: () => Promise<string>;
  list: (root: string, directory: string) => Promise<DirectoryListing>;
  listAbsolute?: (path: string) => Promise<DirectoryListing>;
  stat?: (root: string, path: string) => Promise<FileStat>;
  statAbsolute?: (path: string) => Promise<FileStat>;
  read: (root: string, path: string) => Promise<FileText>;
  readAbsolute?: (path: string) => Promise<FileText>;
  readRange?: (root: string, path: string, offset: number, maxBytes?: number) => Promise<FileRangeText>;
  readRangeAbsolute?: (path: string, offset: number, maxBytes?: number) => Promise<FileRangeText>;
  save: (root: string, path: string, text: string, modifiedMs: number, bytes: number) => Promise<FileText>;
  saveAbsolute?: (path: string, text: string, modifiedMs: number, bytes: number) => Promise<FileText>;
  createFile?: (root: string, path: string, text?: string) => Promise<FileText>;
  createDir?: (root: string, path: string) => Promise<void>;
  rename?: (root: string, from: string, to: string) => Promise<string>;
  deleteEntry?: (root: string, path: string, recursive?: boolean) => Promise<void>;
  absolute: (root: string, path: string) => Promise<string>;
  /** Map an existing absolute path into the group directory. */
  relative?: (root: string, absolute: string) => Promise<string>;
  previewUrl?: (root: string, path: string) => Promise<string>;
  previewUrlAbsolute?: (path: string) => Promise<string>;
  terminalDirectory: (root: string, path: string) => Promise<string>;
  reveal: (root: string, path: string) => Promise<void>;
  revealAbsolute?: (path: string) => Promise<void>;
  openWithDefaultApp: (root: string, path: string) => Promise<void>;
  openWithDefaultAppAbsolute?: (path: string) => Promise<void>;
  pickFile?: (start: string) => Promise<string | null>;
  trash: (root: string, path: string) => Promise<void>;
  /** Absent in preview. The subscription watches nothing until `watchSet`. */
  watchOpen?: () => number;
  watchSet?: (id: number, root: string, directories: string[]) => Promise<WatchNote[]>;
  watchNext?: (id: number) => Promise<string[]>;
  watchClose?: (id: number) => void;
  /** Open-file watch for live disk reload (relative to `root`, or absolute when `root` is empty). */
  fileWatchOpen?: () => number;
  fileWatchSet?: (id: number, root: string, paths: string[]) => Promise<void>;
  fileWatchNext?: (id: number) => Promise<string[]>;
  fileWatchClose?: (id: number) => void;
}
