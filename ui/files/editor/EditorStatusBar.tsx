import { computed, Text, token, View } from "nsh";
import { isRemoteHost, splitHostKey } from "../../hosts";
import { Hint } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { gitScopeLabel, gitStatusColor } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { StatusBarBlameInfo } from "../git-lens";
import type { PathGit } from "../git-status";
import type { BufferEntry } from "./buffer-store";
import { languageLabel } from "./dock-layout";

export interface CustomStatusInfo {
  label: string;
  badge?: string;
  badgeColor?: string;
  meta?: string;
}

/** Compact 24 pt status strip anchored at the bottom of the editor area. */
export function EditorStatusBar(props: {
  path: () => string | null;
  entry: () => BufferEntry | undefined;
  git?: () => PathGit | undefined;
  blame?: () => StatusBarBlameInfo | null;
  onBlamePress?: () => void;
  custom?: () => CustomStatusInfo | null;
  hostLabel?: (hostId: string) => string | undefined;
  onGoToLine?: () => void;
  testID?: string;
}) {
  const custom = computed(() => props.custom?.() ?? null);
  const path = () => props.path();
  const parsed = computed(() => {
    const value = path();
    if (!value) return null;
    const { hostId, raw } = splitHostKey(value);
    const host = isRemoteHost(hostId) ? (props.hostLabel?.(hostId) ?? hostId) : undefined;
    return { raw, host };
  });
  const entry = () => props.entry();
  const git = () => props.git?.();
  const blame = () => props.blame?.() ?? null;
  const language = computed(() => languageLabel(path()));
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

  return <View testID={props.testID ?? "editor-statusbar"}
    class="h-(--height-statusbar) shrink-0 flex-row items-center gap-3 border-t border-border bg-editor-statusbar px-3">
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
        <If when={!!parsed()?.host}>
          <Type testID="editor-status-host" role="caption" tone="foreground" lines={1}>{parsed()!.host!}</Type>
        </If>
        <Type testID="editor-status-path" role="caption" family="mono" tone="muted-foreground"
          class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">
          {parsed()?.raw ?? "No file open"}
        </Type>
        <If when={!!git()}>
          <Text testID="files-git-status" style={{
            fontFamily: monoFont(),
            fontSize: token("text-caption"),
            color: gitStatusColor(git()!.status),
          }}>{git()!.status}</Text>
          <Type role="caption" tone="muted-foreground" lines={1}>{gitScopeLabel(git()!)}</Type>
        </If>
      </View>
      <If when={!!path()}>
        <View class="shrink-0 flex-row items-center gap-3">
          <If when={!!blame()}>
            <View testID="editor-status-blame"
              role={props.onBlamePress ? "button" : undefined}
              accessibilityLabel={blame()!.text}
              tooltip={<Hint>{blame()!.tooltip}</Hint>}
              class="max-w-[260px] flex-row items-center gap-1 rounded-(--radius-control) px-1.5 py-0.5 hover:bg-control-hover"
              style={props.onBlamePress ? { cursor: "pointer" } : undefined}
              onPress={props.onBlamePress}>
              <Icon name="gitCommit" size={11} color={token("muted-foreground")} />
              <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 shrink" lines={1}>
                {blame()!.text}
              </Type>
            </View>
          </If>
          <If when={!!entry()?.dirty()}>
            <View class="flex-row items-center gap-1">
              <View class="h-1.5 w-1.5 rounded-full bg-notification-warning" />
              <Type role="caption" tone="muted-foreground">Modified</Type>
            </View>
          </If>
          <If when={!!language()}>
            <Type testID="editor-status-language" role="caption" tone="muted-foreground">{language()}</Type>
          </If>
          <If when={!!modeLabel()}>
            <Type role="caption" tone="muted-foreground">{modeLabel()}</Type>
          </If>
          <If when={showPosition()}>
            <View role={props.onGoToLine ? "button" : undefined}
              accessibilityLabel={props.onGoToLine ? "Go to line" : undefined}
              tooltip={props.onGoToLine ? <Hint>Go to line…</Hint> : undefined}
              class={props.onGoToLine ? "rounded-(--radius-control) px-1 hover:bg-control-hover" : undefined}
              style={props.onGoToLine ? { cursor: "pointer" } : undefined}
              onPress={props.onGoToLine ? () => props.onGoToLine!() : undefined}>
              <Text testID="editor-status-position" class="tabular-nums" style={{
                fontFamily: monoFont(),
                fontSize: token("text-caption"),
                color: token("muted-foreground"),
              }}>{`Ln ${entry()!.cursor().line}, Col ${entry()!.cursor().column}`}</Text>
            </View>
          </If>
        </View>
      </If>
    </If>
  </View>;
}
