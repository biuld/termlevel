import { computed, Text, token, View, type JSX, type ViewRef } from "nsh";
import { Menu } from "nsh/desktop";
import { isRemoteHost, splitHostKey } from "../../hosts";
import { Hint } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { gitScopeLabel, gitStatusColor, pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { EditorHardTabs, EditorTabSize, SettingsStore } from "../../state";
import type { StatusBarBlameInfo } from "../git";
import type { PathGit } from "../git";
import type { BufferEntry, LineEnding } from "./buffer-store";
import { languageLabel } from "./dock";
import { parseWorktreeFileTab } from "./tabs";

export interface CustomStatusInfo {
  label: string;
  badge?: string;
  badgeColor?: string;
  meta?: string;
}

export function formatPositionLabel(
  cursor: { line: number; column: number },
  stats?: { selectionCount: number; selectedChars: number; selectedLines: number },
): string {
  const base = `Ln ${cursor.line}, Col ${cursor.column}`;
  if (!stats) return base;
  if (stats.selectionCount > 1) {
    return stats.selectedChars > 0
      ? `${base} (${stats.selectionCount} cursors, ${stats.selectedChars} selected)`
      : `${base} (${stats.selectionCount} cursors)`;
  }
  if (stats.selectedChars > 0) {
    return stats.selectedLines > 1
      ? `${base} (${stats.selectedChars} selected, ${stats.selectedLines} lines)`
      : `${base} (${stats.selectedChars} selected)`;
  }
  return base;
}

/** Compact 24 pt status strip anchored at the bottom of the editor area. */
export function EditorStatusBar(props: {
  path: () => string | null;
  entry: () => BufferEntry | undefined;
  settings?: SettingsStore;
  git?: () => PathGit | undefined;
  branchSlot?: () => JSX.Element | null;
  blame?: () => StatusBarBlameInfo | null;
  onBlamePress?: (anchor: ViewRef) => void;
  custom?: () => CustomStatusInfo | null;
  hostLabel?: (hostId: string) => string | undefined;
  onGoToLine?: () => void;
  testID?: string;
}) {
  const custom = computed(() => props.custom?.() ?? null);
  const branchWidget = () => props.branchSlot?.() ?? null;
  const path = () => props.path();
  const parsed = computed(() => {
    const value = path();
    if (!value) return null;
    const wt = parseWorktreeFileTab(value);
    const { hostId, raw } = splitHostKey(wt?.path ?? value);
    const host = isRemoteHost(hostId) ? (props.hostLabel?.(hostId) ?? hostId) : undefined;
    const worktree = wt ? pathBasename(wt.wtRoot, wt.wtRoot) : undefined;
    return { raw, host, worktree };
  });
  const entry = () => props.entry();
  const git = () => props.git?.();
  const blame = () => props.blame?.() ?? null;
  let blameRef: ViewRef | null = null;
  const language = computed(() => languageLabel(parsed()?.raw ?? null));
  const modeLabel = computed(() => {
    const current = entry();
    if (!current) return "";
    if (current.previewMode()) return "Preview";
    if (current.readOnly()) return "Read-only";
    return current.eol() === "\r\n" ? "UTF-8 · CRLF" : "UTF-8";
  });
  const showPosition = computed(() => {
    const current = entry();
    return !!current && current.isLoaded() && !current.loading() && !current.fileNote() && !current.readOnly() && !current.previewMode();
  });
  const indentLabel = computed(() => {
    const s = props.settings;
    if (!s) return "";
    const hard = s.editorHardTabs();
    const size = s.editorTabSize();
    const kind = hard === true ? "Tabs" : hard === false ? "Spaces" : "Indent";
    return size === null ? `${kind}: Auto` : `${kind}: ${size}`;
  });
  const openIndentMenu = () => {
    const s = props.settings;
    if (!s) return;
    const setTab = (size: EditorTabSize) => s.editorTabSize.set(size);
    const setHard = (hard: EditorHardTabs) => s.editorHardTabs.set(hard);
    void Menu.popup([
      { label: "Indent Using Auto", checked: s.editorHardTabs() === null, onSelect: () => setHard(null) },
      { label: "Indent Using Spaces", checked: s.editorHardTabs() === false, onSelect: () => setHard(false) },
      { label: "Indent Using Tabs", checked: s.editorHardTabs() === true, onSelect: () => setHard(true) },
      { type: "separator" },
      { label: "Tab Size: Auto", checked: s.editorTabSize() === null, onSelect: () => setTab(null) },
      { label: "Tab Size: 2", checked: s.editorTabSize() === 2, onSelect: () => setTab(2) },
      { label: "Tab Size: 4", checked: s.editorTabSize() === 4, onSelect: () => setTab(4) },
      { label: "Tab Size: 8", checked: s.editorTabSize() === 8, onSelect: () => setTab(8) },
    ]);
  };
  const openEolMenu = () => {
    const current = entry();
    if (!current || current.readOnly() || current.previewMode()) return;
    const setEol = (next: LineEnding) => current.setLineEnding(next);
    void Menu.popup([
      { label: "LF (Unix / macOS)", checked: current.eol() === "\n", onSelect: () => setEol("\n") },
      { label: "CRLF (Windows)", checked: current.eol() === "\r\n", onSelect: () => setEol("\r\n") },
    ]);
  };

  return <View testID={props.testID ?? "editor-statusbar"}
    class="h-(--height-statusbar) shrink-0 flex-row items-center gap-2.5 border-t border-border bg-editor-statusbar px-3">
    <If when={!!branchWidget()}>
      {branchWidget}
      <View class="h-3.5 w-px bg-border/80" />
    </If>
    <If when={!!custom()}>
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <Type testID="editor-status-path" role="caption" family="mono" tone="muted-foreground"
          class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">{custom()!.label}</Type>
        <If when={!!custom()!.badge}>
          <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: custom()!.badgeColor ?? token("muted-foreground") }}>
            {custom()!.badge}
          </Text>
        </If>
      </View>
      <If when={!!custom()!.meta}>
        <Type role="caption" tone="muted-foreground" lines={1}>{custom()!.meta!}</Type>
      </If>
    </If>
    <If when={!custom()}>
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <If when={!path()}>
          <Type testID="editor-status-empty" role="caption" family="mono" tone="muted-foreground"
            class="min-w-0 shrink" lines={1}>
            No file open
          </Type>
        </If>
        <If when={!!parsed()?.host}>
          <Type testID="editor-status-host" role="caption" tone="foreground" lines={1}>{parsed()!.host!}</Type>
        </If>
        <If when={!!parsed()?.worktree}>
          <View testID="editor-status-worktree" class="flex-row items-center gap-1">
            <Icon name="gitWorktree" size={11} color={token("primary")} />
            <Type role="caption" family="mono" tone="foreground" lines={1}>{parsed()!.worktree!}</Type>
          </View>
        </If>
        <If when={!!git()}>
          <Text testID="files-git-status" style={{
            fontFamily: monoFont(),
            fontSize: token("text-caption"),
            color: gitStatusColor(git()!.status),
          }}>{git()!.status}</Text>
          <Type role="caption" tone="muted-foreground" lines={1}>{gitScopeLabel(git()!)}</Type>
        </If>
        <If when={!!blame()}>
          <View testID="editor-status-blame"
            ref={(ref) => { blameRef = ref; }}
            role={props.onBlamePress ? "button" : undefined}
            accessibilityLabel={blame()!.text}
            tooltip={<Hint>{blame()!.tooltip}</Hint>}
            class="min-w-0 max-w-[340px] shrink flex-row items-center gap-1 rounded-(--radius-control) px-1.5 py-0.5 hover:bg-control-hover"
            style={props.onBlamePress ? { cursor: "pointer" } : undefined}
            onPress={props.onBlamePress ? () => { if (blameRef) props.onBlamePress!(blameRef); } : undefined}>
            <Icon name="gitCommit" size={11} color={token("muted-foreground")} />
            <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 shrink" lines={1}>
              {blame()!.text}
            </Type>
          </View>
        </If>
      </View>
      <If when={!!path()}>
        <View class="shrink-0 flex-row items-center gap-3">
          <If when={!!entry()?.saving()}>
            <Type testID="editor-status-saving" role="caption" tone="muted-foreground">Saving…</Type>
          </If>
          <If when={!entry()?.saving() && !!entry()?.dirty()}>
            <View class="flex-row items-center gap-1">
              <View class="h-1.5 w-1.5 rounded-full bg-notification-warning" />
              <Type role="caption" tone="muted-foreground">Modified</Type>
            </View>
          </If>
          <If when={showPosition() && !!props.settings}>
            <View testID="editor-status-wrap" role="button"
              accessibilityLabel="Toggle word wrap"
              tooltip={<Hint>Toggle word wrap</Hint>}
              class="rounded-(--radius-control) px-1 hover:bg-control-hover"
              style={{ cursor: "pointer" }}
              onPress={() => props.settings!.editorSoftWrap.update((v) => !v)}>
              <Type role="caption" tone={props.settings!.editorSoftWrap() ? "foreground" : "muted-foreground"}>
                {props.settings!.editorSoftWrap() ? "Wrap" : "No Wrap"}
              </Type>
            </View>
            <View testID="editor-status-indent" role="button"
              accessibilityLabel="Change indentation"
              tooltip={<Hint>Configure tab size &amp; spaces/tabs</Hint>}
              class="rounded-(--radius-control) px-1 hover:bg-control-hover"
              style={{ cursor: "pointer" }}
              onPress={openIndentMenu}>
              <Type role="caption" tone="muted-foreground">{indentLabel()}</Type>
            </View>
          </If>
          <If when={!!language()}>
            <Type testID="editor-status-language" role="caption" tone="muted-foreground">{language()}</Type>
          </If>
          <If when={!!modeLabel()}>
            <View testID="editor-status-eol"
              role={showPosition() ? "button" : undefined}
              accessibilityLabel={showPosition() ? "Change line ending" : undefined}
              tooltip={showPosition() ? <Hint>Switch LF / CRLF line endings</Hint> : undefined}
              class={showPosition() ? "rounded-(--radius-control) px-1 hover:bg-control-hover" : undefined}
              style={showPosition() ? { cursor: "pointer" } : undefined}
              onPress={showPosition() ? openEolMenu : undefined}>
              <Type role="caption" tone="muted-foreground">{modeLabel()}</Type>
            </View>
          </If>
          <If when={showPosition()}>
            <View role={props.onGoToLine ? "button" : undefined}
              accessibilityLabel={props.onGoToLine ? "Go to line" : undefined}
              tooltip={props.onGoToLine ? <Hint>Go to line… (⌃G)</Hint> : undefined}
              class={props.onGoToLine ? "rounded-(--radius-control) px-1 hover:bg-control-hover" : undefined}
              style={props.onGoToLine ? { cursor: "pointer" } : undefined}
              onPress={props.onGoToLine ? () => props.onGoToLine!() : undefined}>
              <Text testID="editor-status-position" class="tabular-nums" style={{
                fontFamily: monoFont(),
                fontSize: token("text-caption"),
                color: token("muted-foreground"),
              }}>{formatPositionLabel(entry()!.cursor(), entry()!.selectionStats())}</Text>
            </View>
          </If>
        </View>
      </If>
    </If>
  </View>;
}
