import { cleanup, computed, effect, signal, Text, token, untracked, View } from "nsh";
import { DiffView, type DiffLayout } from "nsh/base";
import { IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitCommitDetail, GitTransport } from "../../git/git-types";
import { fileLineStats, patchForFile, statusColor } from "../../git/HistoryPanel/common";
import { LineDelta } from "../../git/HistoryPanel/CommitChangedFiles";
import { scopedGit } from "../../git/scoped-git";
import type { HistoryController } from "./HistorySidebar";

/** Right-aligned toolbar buttons rendered in DockArea's tab bar for a Commit Diff tab. */
export function CommitDetailToolbar(props: {
  layout: () => DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  canOpenFile: () => boolean;
  onOpenFile: () => void;
  canExport?: () => boolean;
  onExport?: () => void;
  preview?: boolean;
  onPin?: () => void;
}) {
  return <>
    <If when={props.canOpenFile()}>
      <IconButton icon="file" label="Open source file" testID="commit-open-file" tooltipPlacement="bottom" onPress={props.onOpenFile} />
    </If>
    <IconButton icon="diffUnified" label="Unified diff" testID="commit-diff-unified" tooltipPlacement="bottom"
      selected={props.layout() === "unified"} onPress={() => props.onLayout("unified")} />
    <IconButton icon="diffSplit" label="Side-by-side diff" testID="commit-diff-split" tooltipPlacement="bottom"
      selected={props.layout() === "split"} onPress={() => props.onLayout("split")} />
    <If when={!!props.onExport}>
      <IconButton icon="export" label="Export commit patch" testID="commit-tab-export" tooltipPlacement="bottom"
        disabled={props.canExport ? !props.canExport() : false} onPress={props.onExport!} />
    </If>
    <If when={!!props.preview && !!props.onPin}>
      <IconButton icon="pin" label="Pin commit diff tab" testID="commit-pin-tab" tooltipPlacement="bottom" onPress={props.onPin!} />
    </If>
  </>;
}

/** Full-width Commit File Diff viewer rendered in DockArea for the active History commit + file. */
export function LiveCommitDetailPane(props: {
  history: () => HistoryController | null;
  layout: () => DiffLayout;
}) {
  return <View class="h-full min-h-0 flex-col bg-terminal-background">
    <If when={!props.history()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Git is unavailable.</Type>
      </View>
    </If>
    <Each of={props.history() ? [props.history()!] : []} key={(ctrl) => ctrl.instanceId}>{(ctrl) => {
      const { detail, selectedFile, selectedPatch, selectedFileInfo, selectedFileStats, detailLoading } = ctrl().state;
      return <View class="h-full min-h-0 flex-col">
        <If when={!detail() && detailLoading()}>
          <View class="flex-1 items-center justify-center">
            <Type role="body" tone="muted-foreground">Loading commit diff…</Type>
          </View>
        </If>
        <If when={!detail() && !detailLoading()}>
          <View class="flex-1 items-center justify-center gap-2 px-6">
            <Icon name="gitCommit" size={18} />
            <Type role="body" tone="muted-foreground">Select a changed file in History to inspect its diff.</Type>
          </View>
        </If>
        <If when={detail()}>{(item) =>
          <View class="h-full min-h-0 flex-col">
            <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-3">
              <Icon name="gitCommit" size={12} color={token("icon")} />
              <Type role="mono" family="mono" tone="subtle-foreground" class="shrink-0">{item().commit.short}</Type>
              <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
                overflow="ellipsis-middle">{selectedFile() ?? item().commit.subject}</Type>
              <If when={!!selectedFileStats()}>
                <LineDelta additions={selectedFileStats()!.additions} deletions={selectedFileStats()!.deletions} binary={selectedFileStats()!.binary} />
              </If>
              <If when={!!selectedFileInfo()}>
                <Text style={{
                  fontFamily: monoFont(), fontSize: token("text-caption"),
                  color: statusColor(selectedFileInfo()!.status),
                }}>{selectedFileInfo()!.status}</Text>
              </If>
            </View>
            <If when={!!selectedPatch()}>
              <Each of={[`${item().commit.oid}:${selectedFile() ?? ""}:${props.layout()}`]} key={(v) => v}>{() =>
                <DiffView testID={`commit-diff-${props.layout()}`} patch={selectedPatch()} layout={props.layout()}
                  softWrap contextLines={3}
                  fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
                  class="min-h-0 flex-1" />
              }</Each>
            </If>
            <If when={!selectedPatch()}>
              <View class="flex-1 items-center justify-center px-6">
                <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
              </View>
            </If>
          </View>
        }</If>
      </View>;
    }}</Each>
  </View>;
}

const COMMIT_DETAIL_CACHE_CAP = 16;
const commitDetailCache = new Map<string, Promise<GitCommitDetail>>();

function loadCachedCommit(git: GitTransport, repoRoot: string, oid: string): Promise<GitCommitDetail> {
  const key = `${repoRoot}\0${oid}`;
  const hit = commitDetailCache.get(key);
  if (hit) {
    commitDetailCache.delete(key);
    commitDetailCache.set(key, hit);
    return hit;
  }
  const pending = git.commit(repoRoot, oid).catch((err) => {
    if (commitDetailCache.get(key) === pending) commitDetailCache.delete(key);
    throw err;
  });
  commitDetailCache.set(key, pending);
  if (commitDetailCache.size > COMMIT_DETAIL_CACHE_CAP) {
    const oldest = commitDetailCache.keys().next().value;
    if (oldest !== undefined) commitDetailCache.delete(oldest);
  }
  return pending;
}

/** Self-contained pinned commit file diff tab so multiple commit diffs can be compared side by side. */
export function PinnedCommitDetailPane(props: {
  git?: GitTransport;
  repoRoot: string;
  oid: string;
  path?: string;
  layout: () => DiffLayout;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const detail = signal<GitCommitDetail | null>(null);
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
      void loadCachedCommit(git, props.repoRoot, props.oid).then((next) => {
        if (disposed) return;
        detail.set(next);
        error.set("");
      }).catch((err) => {
        if (disposed) return;
        error.set(errorMessage(err, "Could not load commit."));
      }).finally(() => {
        if (!disposed) loading.set(false);
      });
    });
  });

  const targetPath = computed(() => props.path ?? detail()?.files[0]?.path ?? null);
  const targetFile = computed(() => detail()?.files.find((f) => f.path === targetPath()) ?? null);
  const stats = computed(() => {
    const item = detail();
    const file = targetFile();
    return item && file ? fileLineStats(file, item.patch) : null;
  });
  const patch = computed(() => {
    const item = detail();
    const path = targetPath();
    if (!item) return "";
    return path ? patchForFile(item.patch, path) : item.patch;
  });

  return <View class="h-full min-h-0 flex-col bg-terminal-background">
    <If when={loading() && !detail()}>
      <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Loading commit diff…</Type></View>
    </If>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-6"><Type role="body" tone="muted-foreground">{error()}</Type></View>
    </If>
    <If when={detail()}>{(item) =>
      <View class="h-full min-h-0 flex-col">
        <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-3">
          <Icon name="gitCommit" size={12} color={token("icon")} />
          <Type role="mono" family="mono" tone="subtle-foreground" class="shrink-0">{item().commit.short}</Type>
          <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
            overflow="ellipsis-middle">{targetPath() ?? item().commit.subject}</Type>
          <If when={!!stats()}>
            <LineDelta additions={stats()!.additions} deletions={stats()!.deletions} binary={stats()!.binary} />
          </If>
          <If when={!!targetFile()}>
            <Text style={{
              fontFamily: monoFont(), fontSize: token("text-caption"),
              color: statusColor(targetFile()!.status),
            }}>{targetFile()!.status}</Text>
          </If>
        </View>
        <If when={!!patch()}>
          <Each of={[`${item().commit.oid}:${targetPath() ?? ""}:${props.layout()}`]} key={(v) => v}>{() =>
            <DiffView patch={patch()} layout={props.layout()} softWrap contextLines={3}
              fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
              class="min-h-0 flex-1" />
          }</Each>
        </If>
        <If when={!patch()}>
          <View class="flex-1 items-center justify-center px-6">
            <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
          </View>
        </If>
      </View>
    }</If>
  </View>;
}
