import { cleanup, Clipboard, computed, effect, signal, token, untracked, View } from "nsh";
import { Editor, type EditorRef } from "nsh/base";
import { Application, Menu } from "nsh/desktop";
import { createLatestTask } from "../shared/async";
import { Action, AppDialog, DialogActions, Hint, IconButton } from "../shared/controls";
import { monoFont } from "../shared/fonts";
import { errorMessage } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { Workspace } from "../workspace/state";
import type { StandaloneLeave } from "../workspace/state/standalone-editor";
import { FilePreview, previewKind } from "./FilePreview";
import type { FilesTransport, FileText } from "./types";

type PendingLeave = StandaloneLeave | { action: "quit" };

/** Folder-less single-file editor for terminal links and out-of-group paths. */
export function StandaloneEditor(props: {
  workspace: Workspace;
  files: FilesTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
}) {
  const store = props.workspace;
  const path = () => store.standaloneEditor().path;
  const reveal = () => store.standaloneRevealState();

  const text = signal("");
  const saved = signal("");
  const modifiedMs = signal(0);
  const savedBytes = signal(0);
  const fileNote = signal("");
  const previewUrl = signal("");
  const previewMode = signal(false);
  const readOnly = signal(true);
  const loading = signal(false);
  const saving = signal(false);
  const editor = signal<EditorRef | null>(null);
  const confirmDiscard = signal(false);
  const pending = signal<PendingLeave | null>(null);

  const task = createLatestTask();
  let openedPath = "";
  let consumedReveal = 0;

  const dirty = computed(() => text() !== saved());

  effect(() => { store.standaloneUnsaved.set(dirty()); });
  cleanup(() => store.standaloneUnsaved.set(false));

  effect(() => {
    const leave = store.standaloneLeave();
    if (!leave || untracked(() => pending()?.action === "quit")) return;
    pending.set(leave);
    confirmDiscard.set(true);
  });

  effect(() => {
    Application.setQuitRequestOptions({ mainWindowClose: true });
    const stop = Application.on("quitRequest", () => {
      if (untracked(() => text() === saved())) {
        Application.quit();
        return;
      }
      pending.set({ action: "quit" });
      confirmDiscard.set(true);
    });
    cleanup(() => {
      stop();
      Application.setQuitRequestOptions({ mainWindowClose: false });
    });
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

  async function openPath(target: string | null) {
    if (!target) {
      openedPath = "";
      task.invalidate();
      loading.set(false);
      previewUrl.set("");
      previewMode.set(false);
      text.set("");
      saved.set("");
      fileNote.set("");
      readOnly.set(true);
      return;
    }
    if (openedPath === target) return;
    openedPath = target;
    const run = task.next();
    loading.set(true);
    fileNote.set("");
    previewUrl.set("");
    previewMode.set(false);
    const kind = previewKind(target);
    try {
      if ((kind === "image" || kind === "video" || kind === "audio") && props.files.previewUrlAbsolute) {
        const url = await props.files.previewUrlAbsolute(target);
        const svg = kind === "image" && target.toLowerCase().endsWith(".svg") && props.files.readAbsolute
          ? await props.files.readAbsolute(target) : null;
        if (!run.isCurrent()) return;
        if (svg) { applyFile(svg); fileNote.set(""); }
        else { text.set(""); saved.set(""); readOnly.set(true); }
        previewUrl.set(url);
        previewMode.set(true);
        return;
      }
      if (!props.files.readAbsolute) throw new Error("Standalone editing is unavailable.");
      const file = await props.files.readAbsolute(target);
      if (!run.isCurrent()) return;
      applyFile(file);
    } catch (error) {
      if (!run.isCurrent()) return;
      text.set("");
      saved.set("");
      readOnly.set(true);
      fileNote.set(errorMessage(error, "The file cannot be read."));
    } finally {
      if (run.isCurrent()) loading.set(false);
    }
  }

  effect(() => {
    const target = path();
    untracked(() => { void openPath(target); });
  });

  effect(() => {
    const request = reveal();
    if (!request || request.nonce === consumedReveal) return;
    if (path() !== request.path || loading()) return;
    if (fileNote() || readOnly()) { consumedReveal = request.nonce; store.clearStandaloneReveal(); return; }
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
    store.clearStandaloneReveal();
  });

  async function save() {
    const target = path();
    if (!target || readOnly() || saving() || !dirty() || !props.files.saveAbsolute) return;
    saving.set(true);
    try {
      const file = await props.files.saveAbsolute(target, text(), modifiedMs(), savedBytes());
      if (task.isDisposed()) return;
      applyFile(file);
    } catch (error) {
      if (task.isDisposed()) return;
      props.notify("error", "Could not save file", errorMessage(error, "The file cannot be saved."));
    } finally {
      saving.set(false);
    }
  }

  function reload() {
    if (dirty()) return;
    openedPath = "";
    void openPath(path());
  }

  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      props.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  const openWithDefaultApp = () => {
    const target = path();
    if (target && props.files.openWithDefaultAppAbsolute) {
      void run("Could not open file", () => props.files.openWithDefaultAppAbsolute!(target));
    }
  };

  function openMenu() {
    const target = path();
    if (!target) return;
    void Menu.popup([
      { label: "Reveal in Finder", disabled: !props.files.revealAbsolute, onSelect: () => {
        void run("Could not reveal file", () => props.files.revealAbsolute!(target));
      } },
      { label: "Open with default app", disabled: !props.files.openWithDefaultAppAbsolute, onSelect: openWithDefaultApp },
      { label: "Copy path", onSelect: () => {
        void run("Could not copy path", async () => { await Clipboard.writeText(target); });
      } },
      { type: "separator" },
      { label: "Reload from disk", disabled: dirty(), onSelect: reload },
    ]);
  }

  function keepEditing() {
    const leaving = pending()?.action === "quit";
    confirmDiscard.set(false);
    pending.set(null);
    store.standaloneLeave.set(null);
    if (leaving) Application.cancelQuitRequest();
  }

  function finishLeave() {
    const next = pending();
    confirmDiscard.set(false);
    pending.set(null);
    store.standaloneUnsaved.set(false);
    if (next?.action === "quit") {
      store.standaloneLeave.set(null);
      Application.quit();
      return;
    }
    store.releaseStandaloneEditor();
  }

  const canPreview = () => {
    const target = path();
    if (!target || readOnly()) return false;
    return ["markdown", "html"].includes(previewKind(target)) || target.toLowerCase().endsWith(".svg");
  };

  return <View testID="standalone-editor-panel" class="h-full min-h-0 flex-col">
    <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border px-3">
      <Icon name="file" size={14} color={token("icon")} />
      <Type testID="standalone-editor-path" role="body" family="mono" class="min-w-0 flex-1" lines={1}
        overflow="ellipsis-middle" tooltip={path() ? <Hint>{path()!}</Hint> : undefined}>
        {path() ?? "No file open"}
      </Type>
      <If when={canPreview()}>
        <Action testID="standalone-preview-toggle" onPress={() => previewMode.update((value) => !value)}>
          {previewMode() ? "Edit" : "Preview"}
        </Action>
      </If>
      <If when={!!path() && !readOnly() && dirty()}>
        <IconButton icon="save" label="Save file" testID="standalone-save" disabled={saving()} onPress={() => { void save(); }} />
      </If>
      <IconButton icon="more" label="File actions" testID="standalone-actions" disabled={!path()} onPress={openMenu} />
      <IconButton icon="close" label="Close editor" testID="standalone-close" onPress={store.closeEditor} />
    </View>
    <If when={loading()}>
      <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Loading file…</Type></View>
    </If>
    <If when={!loading() && !!fileNote()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{fileNote()}</Type>
        <If when={!!path() && !!props.files.openWithDefaultAppAbsolute}>
          <Action testID="standalone-open-with" onPress={openWithDefaultApp}>Open with default app</Action>
        </If>
      </View>
    </If>
    <If when={!loading() && !fileNote() && !!path() && previewMode()}>
      <FilePreview kind={previewKind(path() ?? "")}
        url={(path() ?? "").toLowerCase().endsWith(".svg") && !readOnly() ? `data:image/svg+xml,${encodeURIComponent(text())}` : previewUrl()}
        text={text()} openWith={openWithDefaultApp} />
    </If>
    <If when={!loading() && !fileNote() && !!path() && !readOnly() && !previewMode()}>
      <Editor testID="standalone-editor" class="min-h-0 flex-1" value={text()} language={path()}
        ref={(ref) => editor.set(ref)}
        readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
        lineHeight={token("leading-body") + 4}
        onChange={({ value }) => text.set(value)} />
    </If>
    <AppDialog open={confirmDiscard()} label="Discard unsaved changes" role="alertdialog" frame="w-[420px]"
      title={pending()?.action === "quit" ? "Quit with unsaved changes?" : "Discard unsaved changes?"}
      description={pending()?.action === "quit"
        ? "This file has edits that are not saved. Quitting closes the window and discards them unless you save."
        : "This file has edits that are not saved."}
      dismiss={keepEditing}>
      <DialogActions>
        <Action onPress={keepEditing}>Keep editing</Action>
        <Action testID="standalone-discard" onPress={() => { saved.set(text()); finishLeave(); }}>Discard</Action>
        <Action primary testID="standalone-save-leave" onPress={() => { void save().then(() => { if (text() === saved()) finishLeave(); }); }}>Save</Action>
      </DialogActions>
    </AppDialog>
  </View>;
}
