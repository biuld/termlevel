import { Files } from "termlevel/native";
import type { FilesTransport } from "./types";

/** Real disk access. Importing this module does not list anything. */
export const nativeFileTransport: FilesTransport = {
    list: (root, directory) => Files.list(root, directory),
    read: (root, path) => Files.read(root, path),
    readAbsolute: (path) => Files.readAbsolute(path),
    save: (root, path, text, modifiedMs, bytes) => Files.save(root, path, text, modifiedMs, bytes),
    saveAbsolute: (path, text, modifiedMs, bytes) => Files.saveAbsolute(path, text, modifiedMs, bytes),
    absolute: (root, path) => Files.absolute(root, path),
    relative: (root, absolute) => Files.relative(root, absolute),
    previewUrl: (root, path) => Files.previewUrl(root, path),
    previewUrlAbsolute: (path) => Files.previewUrlAbsolute(path),
    terminalDirectory: (root, path) => Files.terminalDirectory(root, path),
    reveal: (root, path) => Files.reveal(root, path),
    revealAbsolute: (path) => Files.revealAbsolute(path),
    openWithDefaultApp: (root, path) => Files.openWithDefaultApp(root, path),
    openWithDefaultAppAbsolute: (path) => Files.openWithDefaultAppAbsolute(path),
    pickFile: (start) => Files.pickFile(start),
    trash: (root, path) => Files.trash(root, path),
    watchOpen: () => Files.watchOpen(),
    watchSet: (id, root, directories) => Files.watchSet(id, root, directories),
    watchNext: (id) => Files.watchNext(id),
    watchClose: (id) => Files.watchClose(id),
    fileWatchOpen: () => Files.fileWatchOpen(),
    fileWatchSet: (id, root, paths) => Files.fileWatchSet(id, root, paths),
    fileWatchNext: (id) => Files.fileWatchNext(id),
    fileWatchClose: (id) => Files.fileWatchClose(id),
};
