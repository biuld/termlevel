import { Menu } from "nsh/desktop";
import { pathDirname } from "../../shared/format";
import type { FileEntry, FilesTransport } from "../types";
import type { createFileOpController } from "./FileOpDialogs";

/** Opens the context menu for a row in the group Files tree. */
export function openFilesTreeContextMenu(input: {
  path: string;
  at?: { x: number; y: number };
  root: string;
  transport: FilesTransport;
  item?: FileEntry;
  fileOps: ReturnType<typeof createFileOpController>;
  onRevealInFinder: (path: string) => void;
  onOpenWithDefaultApp: (path: string) => void;
  onOpenTerminal: (cwd: string) => void;
  onCopyPath: (path: string) => void;
  onCopyRelativePath?: (path: string) => void;
  onShowGitHistory?: (path: string) => void;
  onCompareWithBranch?: (path: string) => void;
  onUploadFiles?: (targetDir: string) => void;
  onUploadFolder?: (targetDir: string) => void;
  onDownload?: (path: string, isDir: boolean) => void;
  onRequestTrash: (path: string) => void;
  run: (title: string, action: () => Promise<void>) => Promise<void>;
}) {
  const { path, at, root, transport, item, fileOps } = input;
  const remote = !!transport.remote;
  const isDir = item?.kind === "directory";
  const targetDir = isDir ? path : pathDirname(path);
  const hasMutate = !!(transport.createFile || transport.createDir || transport.rename);
  void Menu.popup([
    ...(transport.createFile ? [{ label: "New file…", symbol: "doc.badge.plus", onSelect: () => fileOps.open({ kind: "new-file", target: targetDir, isDir: false }) }] : []),
    ...(transport.createDir ? [{ label: "New folder…", symbol: "folder.badge.plus", onSelect: () => fileOps.open({ kind: "new-folder", target: targetDir, isDir: true }) }] : []),
    ...(transport.rename ? [{ label: "Rename…", symbol: "pencil", onSelect: () => fileOps.open({ kind: "rename", target: path, isDir }) }] : []),
    ...(!isDir && transport.createFile ? [{ label: "Duplicate…", symbol: "doc.on.doc", onSelect: () => fileOps.open({ kind: "duplicate", target: path, isDir: false }) }] : []),
    ...(hasMutate ? [{ type: "separator" as const }] : []),
    ...(!remote ? [
      { label: "Reveal in Finder", symbol: "folder", onSelect: () => input.onRevealInFinder(path) },
      { label: "Open with default app", symbol: "arrow.up.right.square", onSelect: () => input.onOpenWithDefaultApp(path) },
    ] : [
      ...(input.onDownload ? [{ label: "Download…", symbol: "arrow.down.circle", onSelect: () => input.onDownload!(path, isDir) }] : []),
      ...(input.onUploadFiles ? [{ label: "Upload files…", symbol: "arrow.up.circle", onSelect: () => input.onUploadFiles!(targetDir) }] : []),
      ...(input.onUploadFolder ? [{ label: "Upload folder…", symbol: "folder.badge.plus", onSelect: () => input.onUploadFolder!(targetDir) }] : []),
    ]),
    ...(input.onShowGitHistory ? [{ label: "Show Git History", symbol: "clock.arrow.circlepath", onSelect: () => input.onShowGitHistory!(path) }] : []),
    ...(!isDir && input.onCompareWithBranch ? [{ label: "Compare with Branch or Tag…", symbol: "arrow.triangle.branch", onSelect: () => input.onCompareWithBranch!(path) }] : []),
    {
      label: "Open terminal here",
      symbol: "terminal",
      onSelect: () => {
        void input.run("Could not open terminal", async () => input.onOpenTerminal(await transport.terminalDirectory(root, path)));
      },
    },
    { label: "Copy path", symbol: "doc.on.doc", onSelect: () => input.onCopyPath(path) },
    ...(input.onCopyRelativePath ? [{ label: "Copy relative path", symbol: "doc.on.doc", onSelect: () => input.onCopyRelativePath!(path) }] : []),
    ...(!remote ? [
      { type: "separator" as const },
      { label: "Move to Trash", symbol: "trash", destructive: true, onSelect: () => input.onRequestTrash(path) },
    ] : transport.deleteEntry ? [
      { type: "separator" as const },
      { label: "Delete…", symbol: "trash", destructive: true, onSelect: () => fileOps.open({ kind: "delete", target: path, isDir }) },
    ] : []),
  ], at);
}
