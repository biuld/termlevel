import { computed, effect, signal, untracked } from "nsh";
import type { EditorDecoration, EditorRef } from "nsh/base";
import { createLatestTask } from "../../shared/async";
import { errorMessage, pathDirname } from "../../shared/format";
import type { FilesReveal } from "../../workspace/state/files";
import type { GitTransport } from "../../git/git-types";
import { watchGitHunks } from "../git-hunks";
import type { GitOverlay } from "../git-status";
import { previewKind } from "../FilePreview";
import type { DirectoryListing, FileEntry, FilesTransport, FileText } from "../types";

export function createFileBuffer(input: {
  root: () => string;
  selected: () => string | null;
  reveal: () => FilesReveal | null | undefined;
  onRevealed?: () => void;
  transport: FilesTransport;
  git?: GitTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
  gitMarks: () => GitOverlay;
  listings: () => Record<string, DirectoryListing>;
  entryOf: (path: string) => FileEntry | null;
}) {
  const text = signal("");
  const saved = signal("");
  const modifiedMs = signal(0);
  const savedBytes = signal(0);
  const fileNote = signal("");
  const previewUrl = signal("");
  const previewMode = signal(false);
  const readOnly = signal(true);
  const loadingFile = signal(false);
  const saving = signal(false);
  const lineMarks = signal<EditorDecoration[]>([]);
  const editor = signal<EditorRef | null>(null);
  const task = createLatestTask();
  let openedKey = "";
  let consumedReveal = 0;

  const dirty = computed(() => text() !== saved());

  watchGitHunks({
    diff: input.git ? (root, path, mode) => input.git!.diff(root, path, mode) : undefined,
    root: input.root,
    path: input.selected,
    mark: () => {
      const path = input.selected();
      return path ? input.gitMarks().files.get(path) : undefined;
    },
    prefix: () => input.gitMarks().prefix,
    saved: () => saved(),
    clean: () => text() === saved(),
    editable: () => !readOnly() && !fileNote() && !loadingFile(),
    onMarks: (marks) => lineMarks.set(marks),
  });

  function applyFile(file: FileText) {
    const blocked = file.binary || file.truncated || file.lossy;
    text.set(blocked ? "" : file.text);
    saved.set(blocked ? "" : file.text);
    modifiedMs.set(file.modifiedMs);
    savedBytes.set(file.bytes);
    readOnly.set(blocked);
    fileNote.set(file.binary
      ? "This file is binary. Open it with the default app."
      : file.truncated
        ? "This file is larger than 512 KiB."
        : file.lossy
          ? "This file is not valid UTF-8."
          : "");
  }

  async function openFile(root: string, path: string | null, entry: FileEntry | null) {
    const key = path ? `${root}\0${path}` : "";
    if (!path || !entry || (entry.kind !== "file" && entry.kind !== "symlink")) {
      openedKey = "";
      task.invalidate();
      loadingFile.set(false);
      previewUrl.set("");
      previewMode.set(false);
      text.set("");
      saved.set("");
      fileNote.set(path && input.gitMarks().files.get(path)?.deleted ? "This file was deleted." : path && entry ? "Open a file to edit it." : "");
      readOnly.set(true);
      return;
    }
    if (openedKey === key) return;
    openedKey = key;
    const run = task.next();
    loadingFile.set(true);
    fileNote.set("");
    previewUrl.set("");
    previewMode.set(false);
    const kind = previewKind(path);
    try {
      if ((kind === "image" || kind === "video" || kind === "audio") && input.transport.previewUrl) {
        const url = await input.transport.previewUrl(root, path);
        const svg = kind === "image" && path.toLowerCase().endsWith(".svg")
          ? await input.transport.read(root, path) : null;
        if (!run.isCurrent()) return;
        if (svg) { applyFile(svg); fileNote.set(""); }
        else { text.set(""); saved.set(""); readOnly.set(true); }
        previewUrl.set(url);
        previewMode.set(true);
        return;
      }
      const file = await input.transport.read(root, path);
      if (!run.isCurrent()) return;
      applyFile(file);
    } catch (error) {
      if (!run.isCurrent()) return;
      text.set("");
      saved.set("");
      readOnly.set(true);
      fileNote.set(errorMessage(error, "The file cannot be read."));
    } finally {
      if (run.isCurrent()) loadingFile.set(false);
    }
  }

  effect(() => {
    const root = input.root();
    const path = input.selected();
    const entry = path ? input.entryOf(path) : null;
    const parent = path ? pathDirname(path) : "";
    if (path && !entry && !input.listings()[parent]) return;
    untracked(() => { void openFile(root, path, entry); });
  });

  // A terminal link reveals the loaded file after the editor mounts. The
  // nonce makes opening the same path:line twice run again.
  effect(() => {
    const request = input.reveal();
    if (!request || request.nonce === consumedReveal) return;
    if (input.selected() !== request.path || loadingFile()) return;
    if (fileNote() || readOnly()) { consumedReveal = request.nonce; input.onRevealed?.(); return; }
    if (previewMode()) {
      previewMode.set(false);
      return;
    }
    const current = editor();
    if (!current) return;
    const lines = text().split("\n");
    const line = Math.min(Math.max((request.line ?? 1) - 1, 0), Math.max(lines.length - 1, 0));
    const column = Math.min(Math.max((request.column ?? 1) - 1, 0), lines[line]?.length ?? 0);
    const position = { line, column };
    current.setSelections([{ anchor: position, head: position }]);
    current.revealPosition(position, true);
    current.focus();
    consumedReveal = request.nonce;
    input.onRevealed?.();
  });

  async function save() {
    const path = input.selected();
    if (!path || readOnly() || saving() || !dirty()) return;
    saving.set(true);
    try {
      const file = await input.transport.save(input.root(), path, text(), modifiedMs(), savedBytes());
      if (task.isDisposed()) return;
      applyFile(file);
    } catch (error) {
      if (task.isDisposed()) return;
      input.notify("error", "Could not save file", errorMessage(error, "The file cannot be saved."));
    } finally {
      saving.set(false);
    }
  }

  return {
    text, saved, dirty, fileNote, previewUrl, previewMode, readOnly, loadingFile, saving, lineMarks, editor,
    save,
    invalidateOpen: () => { openedKey = ""; },
    markClean: () => { saved.set(text()); },
  };
}
