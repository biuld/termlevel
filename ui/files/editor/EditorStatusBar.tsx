import { computed, Text, token, View } from "nsh";
import { monoFont } from "../../shared/fonts";
import { gitScopeLabel, gitStatusColor } from "../../shared/format";
import { Type } from "../../shared/type";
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
  custom?: () => CustomStatusInfo | null;
  testID?: string;
}) {
  const custom = computed(() => props.custom?.() ?? null);
  const path = () => props.path();
  const entry = () => props.entry();
  const git = () => props.git?.();
  const language = computed(() => languageLabel(path()));
  const modeLabel = computed(() => {
    const current = entry();
    if (!current) return "";
    if (current.previewMode()) return "Preview";
    if (current.readOnly()) return "Read-only";
    return "UTF-8";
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
        <Type testID="editor-status-path" role="caption" family="mono" tone="muted-foreground"
          class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">
          {path() ?? "No file open"}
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
            <Text testID="editor-status-position" class="tabular-nums" style={{
              fontFamily: monoFont(),
              fontSize: token("text-caption"),
              color: token("muted-foreground"),
            }}>{`Ln ${entry()!.cursor().line}, Col ${entry()!.cursor().column}`}</Text>
          </If>
        </View>
      </If>
    </If>
  </View>;
}
