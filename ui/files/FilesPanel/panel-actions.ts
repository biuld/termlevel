import { Clipboard, type Signal } from "nsh";
import { errorMessage, pathDirname } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { BufferStore } from "../editor";
import { matchesPathOrPrefix, parseWorktreeFileTab } from "../editor";
import type { JumpHistory } from "../navigation";
import type { FileTree } from "../tree";
import { promptAndDownload, promptAndUploadFiles, promptAndUploadFolder, uploadDroppedFiles } from "../../transfers";
import type { FilesTransport } from "../types";
import { openFilesTreeContextMenu } from "./context-menu";
import { createFileOpController } from "./FileOpDialogs";

/** Coordinates filesystem actions, context menu, and Trash confirmation for `FilesPanel`. */
export function createFilesPanelActions(input: {
  root: () => string;
  transport: () => FilesTransport | undefined;
  openTabs: () => readonly string[];
  tree: () => FileTree;
  buffers: BufferStore;
  history: JumpHistory;
  confirmTrash: Signal<boolean>;
  trashPath: Signal<string | null>;
  notify: NotifyFn;
  onOpenTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onClosePrefix?: (path: string) => void;
  onRenamePath?: (from: string, to: string) => void;
  onOpenTerminal: (cwd: string) => void;
  clearActiveVirtual: () => void;
  reloadDirectory: (dir: string) => void;
  onShowGitHistory?: (path: string) => void;
  onCompareWithBranch?: (path: string) => void;
}) {
  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      input.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  const isRemote = () => !!input.transport()?.remote;
  const remoteHostId = () => {
    const t = input.transport();
    return t?.remote && t.hostId ? t.hostId : null;
  };

  const uploadFiles = (targetDir: string) => {
    const hostId = remoteHostId();
    if (hostId) void promptAndUploadFiles({ hostId, root: input.root(), targetDir, notify: input.notify });
  };

  const uploadFolder = (targetDir: string) => {
    const hostId = remoteHostId();
    if (hostId) void promptAndUploadFolder({ hostId, root: input.root(), targetDir, notify: input.notify });
  };

  const uploadDropped = (targetDir: string, uris: string[]) => {
    const hostId = remoteHostId();
    if (hostId) uploadDroppedFiles({ hostId, root: input.root(), targetDir, uris, notify: input.notify });
  };

  const resolveTarget = (id: string) => {
    const wt = parseWorktreeFileTab(id);
    return wt ? { root: wt.wtRoot, path: wt.path } : { root: input.root(), path: id };
  };

  const downloadPath = (path: string, isDir = false) => {
    const hostId = remoteHostId();
    const target = resolveTarget(path);
    if (hostId) void promptAndDownload({ hostId, root: target.root, remotePath: target.path, isDir, notify: input.notify });
  };

  const openWithDefaultApp = (path: string) => {
    const t = input.transport();
    const target = resolveTarget(path);
    if (t && !isRemote()) void run("Could not open file", () => t.openWithDefaultApp(target.root, target.path));
  };

  const revealInFinder = (path: string) => {
    const t = input.transport();
    const target = resolveTarget(path);
    if (t && !isRemote()) void run("Could not reveal file", () => t.reveal(target.root, target.path));
  };

  const copyPath = (path: string) => {
    const t = input.transport();
    const target = resolveTarget(path);
    if (t) void run("Could not copy path", async () => { await Clipboard.writeText(await t.absolute(target.root, target.path)); });
  };

  const copyRelativePath = (path: string) => {
    const target = resolveTarget(path);
    void run("Could not copy relative path", async () => { await Clipboard.writeText(target.path); });
  };

  const closeAffectedTabs = (target: string) => {
    const affected = input.openTabs().filter((id) => matchesPathOrPrefix(id, target));
    for (const id of affected) input.buffers.discard(id);
    if (input.onClosePrefix) input.onClosePrefix(target);
    else for (const id of affected) input.onCloseTab(id);
  };

  const fileOps = createFileOpController({
    root: input.root,
    transport: input.transport,
    onCreatedFile: (rel, parent) => {
      input.reloadDirectory(parent);
      input.clearActiveVirtual();
      input.onOpenTab(rel);
    },
    onCreatedDir: (parent) => input.reloadDirectory(parent),
    onRenamed: (from, to) => {
      input.buffers.renamePrefix(from, to);
      input.history.renamePrefix(from, to);
      if (input.onRenamePath) {
        input.onRenamePath(from, to);
      } else if (input.openTabs().includes(from)) {
        input.onCloseTab(from);
        input.onOpenTab(to);
      }
      input.reloadDirectory(pathDirname(from));
      const nextParent = pathDirname(to);
      if (nextParent !== pathDirname(from)) input.reloadDirectory(nextParent);
    },
    onDeleted: (path) => {
      closeAffectedTabs(path);
      input.reloadDirectory(pathDirname(path));
    },
  });

  function menu(path: string, at?: { x: number; y: number }) {
    const t = input.transport();
    if (!t) return;
    openFilesTreeContextMenu({
      path, at, root: input.root(), transport: t, item: input.tree().entries.get(path),
      fileOps, onRevealInFinder: revealInFinder, onOpenWithDefaultApp: openWithDefaultApp,
      onOpenTerminal: input.onOpenTerminal, onCopyPath: copyPath, onCopyRelativePath: copyRelativePath,
      onShowGitHistory: input.onShowGitHistory,
      onCompareWithBranch: input.onCompareWithBranch,
      onUploadFiles: remoteHostId() ? uploadFiles : undefined,
      onUploadFolder: remoteHostId() ? uploadFolder : undefined,
      onDownload: remoteHostId() ? downloadPath : undefined,
      onRequestTrash: (target) => { input.trashPath.set(target); input.confirmTrash.set(true); }, run,
    });
  }

  const confirmMoveToTrash = () => {
    const path = input.trashPath();
    input.confirmTrash.set(false);
    const t = input.transport();
    if (!path || !t) return;
    void run("Could not move to Trash", async () => {
      await t.trash(input.root(), path);
      closeAffectedTabs(path);
      input.reloadDirectory(pathDirname(path));
    });
  };

  return {
    isRemote, openWithDefaultApp, revealInFinder, copyPath, copyRelativePath,
    uploadFiles, uploadFolder, uploadDropped, downloadPath, fileOps, menu, confirmMoveToTrash,
  };
}
