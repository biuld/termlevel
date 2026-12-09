import { Files } from "termlevel/native";
import type { FilesTransport } from "./types";

/** Create a host-scoped native `FilesTransport` backed by `termleveld` gRPC. */
export function createNativeFileTransport(hostId?: string | null): FilesTransport {
  const host = hostId && hostId !== "local" ? hostId : null;
  const remote = host !== null;
  return {
    remote,
    hostId: host ?? "local",
    homeDir: () => Files.homeDir(host),
    list: (root, directory) => Files.list(root, directory, host),
    listAbsolute: (path) => Files.listAbsolute(path, host),
    stat: (root, path) => Files.stat(root, path, host),
    statAbsolute: (path) => Files.statAbsolute(path, host),
    read: (root, path) => Files.read(root, path, host),
    readAbsolute: (path) => Files.readAbsolute(path, host),
    readRange: (root, path, offset, maxBytes = 65536) => Files.readRange(root, path, offset, maxBytes, host),
    readRangeAbsolute: (path, offset, maxBytes = 65536) => Files.readRangeAbsolute(path, offset, maxBytes, host),
    save: (root, path, text, modifiedMs, bytes) => Files.save(root, path, text, modifiedMs, bytes, host),
    saveAbsolute: (path, text, modifiedMs, bytes) => Files.saveAbsolute(path, text, modifiedMs, bytes, host),
    createFile: (root, path, text = "") => Files.createFile(root, path, text, host),
    createDir: (root, path) => Files.createDir(root, path, host),
    rename: (root, from, to) => Files.rename(root, from, to, host),
    deleteEntry: (root, path, recursive = false) => Files.delete(root, path, recursive, host),
    absolute: (root, path) => Files.absolute(root, path, host),
    relative: (root, absolute) => Files.relative(root, absolute, host),
    previewUrl: (root, path) => Files.previewUrl(root, path, host),
    previewUrlAbsolute: (path) => Files.previewUrlAbsolute(path, host),
    terminalDirectory: (root, path) => Files.terminalDirectory(root, path, host),
    reveal: (root, path) => Files.reveal(root, path, host),
    revealAbsolute: (path) => Files.revealAbsolute(path, host),
    openWithDefaultApp: (root, path) => Files.openWithDefaultApp(root, path, host),
    openWithDefaultAppAbsolute: (path) => Files.openWithDefaultAppAbsolute(path, host),
    ...(remote ? {} : { pickFile: (start: string) => Files.pickFile(start) }),
    trash: (root, path) => Files.trash(root, path, host),
    watchOpen: () => Files.watchOpen(host),
    watchSet: (id, root, directories) => Files.watchSet(id, root, directories),
    watchNext: (id) => Files.watchNext(id),
    watchClose: (id) => Files.watchClose(id),
    fileWatchOpen: () => Files.fileWatchOpen(host),
    fileWatchSet: (id, root, paths) => Files.fileWatchSet(id, root, paths),
    fileWatchNext: (id) => Files.fileWatchNext(id),
    fileWatchClose: (id) => Files.fileWatchClose(id),
  };
}

/** Real local disk access. Importing this module does not list anything. */
export const nativeFileTransport: FilesTransport = createNativeFileTransport();
