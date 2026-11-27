import { cleanup, Clipboard, computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";
import { DiffView, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitCommitDetail, GitTransport } from "../../git/git-types";
import { commitLineStats, fileLineStats, fullDate, patchForFile, RefChip, statusColor } from "../../git/HistoryPanel/common";
import { scopedGit } from "../../git/scoped-git";
import type { HistoryController } from "./HistorySidebar";

/** Right-aligned toolbar buttons rendered in DockArea's tab bar for a Commit Detail tab. */
export function CommitDetailToolbar(props: {
  canOpenFile: () => boolean;
  onOpenFile: () => void;
  canExport?: () => boolean;
  onExport?: () => void;
  preview?: boolean;
  onPin?: () => void;
}) {
  return <>
    <If when={props.canOpenFile()}>
      <IconButton icon="file" label="Open file in Editor" testID="commit-open-file" tooltipPlacement="bottom" onPress={props.onOpenFile} />
    </If>
    <If when={!!props.onExport}>
      <IconButton icon="export" label="Export commit patch" testID="commit-tab-export" tooltipPlacement="bottom"
        disabled={props.canExport ? !props.canExport() : false} onPress={props.onExport!} />
    </If>
    <If when={!!props.preview && !!props.onPin}>
      <IconButton icon="pin" label="Pin commit tab" testID="commit-pin-tab" tooltipPlacement="bottom" onPress={props.onPin!} />
    </If>
  </>;
}

/** Live Commit Detail panel rendered in DockArea for the active History selection. */
export function LiveCommitDetailPane(props: {
  history: () => HistoryController | null;
}) {
  return <View class="h-full min-h-0 flex-col">
    <If when={!props.history()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Git is unavailable.</Type>
      </View>
    </If>
    <If when={props.history()}>{(ctrl) => {
      const { DetailNarrow } = ctrl().views;
      return <View class="h-full min-h-0 flex-col">
        <DetailNarrow />
      </View>;
    }}</If>
  </View>;
}

/** Self-contained pinned commit tab so two commits can be inspected side by side in DockArea. */
export function PinnedCommitDetailPane(props: {
  git?: GitTransport;
  repoRoot: string;
  oid: string;
  onOpenFile: (repoRoot: string, path: string) => void;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const detail = signal<GitCommitDetail | null>(null);
  const selectedFile = signal<string | null>(null);
  const loading = signal(true);
  const error = signal("");
  let disposed = false;
  cleanup(() => { disposed = true; });

  effect(() => {
    if (!git) {
      loading.set(false);
      error.set("Git is unavailable.");
      return;
    }
    untracked(() => {
      loading.set(true);
      void git.commit(props.repoRoot, props.oid).then((next) => {
        if (disposed) return;
        detail.set(next);
        selectedFile.set(next.files[0]?.path ?? null);
        error.set("");
      }).catch((err) => {
        if (disposed) return;
        error.set(errorMessage(err, "Could not load commit."));
      }).finally(() => {
        if (!disposed) loading.set(false);
      });
    });
  });

  const patch = computed(() => {
    const item = detail();
    const path = selectedFile();
    if (!item) return "";
    return path ? patchForFile(item.patch, path) : item.patch;
  });

  const stats = computed(() => detail() ? commitLineStats(detail()!) : null);

  return <View class="h-full min-h-0 flex-col">
    <If when={loading() && !detail()}>
      <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Loading commit…</Type></View>
    </If>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-6"><Type role="body" tone="muted-foreground">{error()}</Type></View>
    </If>
    <If when={detail()}>{(item) =>
      <ResizablePanelGroup axis="horizontal" class="min-h-0 flex-1"
        handleClass={resizeHandleClass} handleAccessibilityLabel="Resize commit details and patch">
        <ResizablePanel size={300} minSize={200} maxSize={440}>
          <View class="h-full min-h-0 flex-col border-r border-border">
            <View class="shrink-0 gap-1 border-b border-border px-3 py-2">
              <Type role="body" lines={2}>{item().commit.subject}</Type>
              <View class="flex-row items-center gap-1.5">
                <Type role="mono" family="mono" tone="subtle-foreground">{item().commit.short}</Type>
                <IconButton icon="copy" label="Copy commit hash" onPress={() => { void Clipboard.writeText(item().commit.oid); }} />
                <If when={!!stats()}>
                  <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("group-green") }}>{`+${stats()!.additions}`}</Text>
                  <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("destructive") }}>{`-${stats()!.deletions}`}</Text>
                </If>
              </View>
              <View class="flex-row items-center gap-1.5">
                <Type role="caption" tone="muted-foreground" lines={1}>{item().commit.author}</Type>
                <Type role="caption" tone="subtle-foreground" lines={1}>{fullDate(item().commit.timestamp)}</Type>
              </View>
              <If when={item().commit.refs.length > 0}>
                <View class="flex-row flex-wrap gap-1">
                  <Each of={item().commit.refs.slice(0, 4)}>{(ref) => <RefChip label={ref()} compact />}</Each>
                </View>
              </If>
            </View>
            <Scroll class="min-h-0 flex-1" contentClass="flex-col py-1">
              <Each of={item().files} key={(f) => f.path}>{(file) => {
                const active = () => selectedFile() === file().path;
                const rowStats = () => fileLineStats(file(), item().patch);
                return <View testID={`pinned-commit-file-${slugifyId(file().path)}`}
                  role="button"
                  onPress={(event) => {
                    selectedFile.set(file().path);
                    if (event.clickCount >= 2) props.onOpenFile(props.repoRoot, file().path);
                  }}
                  class="h-6 flex-row items-center gap-1.5 px-3 hover:bg-tab-selected"
                  classList={{ "bg-tab-selected": active() }}>
                  <Text style={{ width: 12, textAlign: "center", fontFamily: monoFont(), fontSize: token("text-caption"), color: statusColor(file().status) }}>
                    {file().status}
                  </Text>
                  <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"} class="min-w-0 flex-1" lines={1}>
                    {file().path}
                  </Type>
                  <If when={!!rowStats() && !rowStats()!.binary}>
                    <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("group-green") }}>{`+${rowStats()!.additions}`}</Text>
                    <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("destructive") }}>{`-${rowStats()!.deletions}`}</Text>
                  </If>
                </View>;
              }}</Each>
            </Scroll>
          </View>
        </ResizablePanel>
        <ResizablePanel minSize={240}>
          <View class="h-full min-h-0 flex-col">
            <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-3">
              <Icon name="file" size={12} color={token("icon")} />
              <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
                {selectedFile() ?? "Commit patch"}
              </Type>
              <If when={!!selectedFile()}>
                <IconButton icon="file" label="Open in Editor" onPress={() => props.onOpenFile(props.repoRoot, selectedFile()!)} />
              </If>
            </View>
            <If when={!!patch()}>
              <DiffView patch={patch()} layout="unified" softWrap contextLines={3}
                fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
                class="min-h-0 flex-1" />
            </If>
            <If when={!patch()}>
              <View class="flex-1 items-center justify-center px-6">
                <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
              </View>
            </If>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    }</If>
  </View>;
}
