import { cleanup, computed, effect, signal, Text, token, untracked, View } from "nsh";
import { DiffView, Toggle, type DiffLayout, type DiffViewRef } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitCommitDetail, GitDiffContent, GitTransport } from "../../git/git-types";
import { scopedGit } from "../../git/scoped-git";
import { fileLineStats, LineDelta, patchForFile, patchLineStats, statusColor } from "../../git/HistoryPanel";
import { createDiffScrollTracker } from "./diff-scroll";

const COMMIT_DETAIL_CACHE_CAP = 16;
const COMMIT_FILE_DIFF_CACHE_CAP = 32;
const commitDetailCache = new Map<string, Promise<GitCommitDetail>>();
const commitFileContentCache = new Map<string, Promise<GitDiffContent>>();

function hostKey(git: GitTransport): string {
  return git.hostId ?? "local";
}

function lruGetOrLoad<T>(
  cache: Map<string, Promise<T>>,
  cap: number,
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const pending = loader().catch((err) => {
    if (cache.get(key) === pending) cache.delete(key);
    throw err;
  });
  cache.set(key, pending);
  if (cache.size > cap) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return pending;
}

function loadCachedCommit(git: GitTransport, repoRoot: string, oid: string, parentIndex = 0): Promise<GitCommitDetail> {
  const key = `${hostKey(git)}\0${repoRoot}\0${oid}\0${parentIndex}`;
  return lruGetOrLoad(commitDetailCache, COMMIT_DETAIL_CACHE_CAP, key, () => git.commit(repoRoot, oid, parentIndex));
}

function loadCachedCommitFileContent(git: GitTransport, repoRoot: string, oid: string, path: string, parentIndex = 0): Promise<GitDiffContent> {
  const key = `${hostKey(git)}\0${repoRoot}\0${oid}\0${parentIndex}\0${path}`;
  return lruGetOrLoad(commitFileContentCache, COMMIT_FILE_DIFF_CACHE_CAP, key, () =>
    git.commitFileContent
      ? git.commitFileContent(repoRoot, oid, path, parentIndex)
      : git.commitFileDiff!(repoRoot, oid, path, parentIndex).then((patch): GitDiffContent => ({
        patch,
        oldText: null,
        newText: null,
      })),
  );
}

function isBinaryPatch(patch: string): boolean {
  return patch.includes("\nBinary files ") || patch.startsWith("Binary files ") || patch.includes("\nGIT binary patch");
}

/** Self-contained commit file diff tab so multiple commit diffs can be compared side by side. */
export function CommitDetailPane(props: {
  git?: GitTransport;
  repoRoot: string;
  oid: string;
  path?: string;
  parentIndex?: number;
  layout: () => DiffLayout;
  ignoreWhitespace?: () => boolean;
  onToggleIgnoreWhitespace?: () => void;
  onOpenFile?: (line?: number) => void;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  canExport?: () => boolean;
  onExport?: () => void;
  getScrollY?: () => number;
  onScrollChange?: (y: number) => void;
  diffRef?: (ref: DiffViewRef) => void;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const scroll = createDiffScrollTracker({ getScrollY: props.getScrollY, onScrollChange: props.onScrollChange });
  const useSingleFileRpc = !!props.path && !!(git?.commitFileContent || git?.commitFileDiff);
  const detail = signal<GitCommitDetail | null>(null);
  const singleContent = signal<GitDiffContent | null>(null);
  const loading = signal(true);
  const error = signal("");
  const expandAll = signal(false);
  let mountedDiff: DiffViewRef | null = null;
  let disposed = false;
  cleanup(() => { disposed = true; scroll.dispose(); });

  effect(() => {
    if (!git) {
      loading.set(false);
      error.set("Git is unavailable.");
      return;
    }
    untracked(() => {
      loading.set(true);
      const parentIdx = props.parentIndex ?? 0;
      if (useSingleFileRpc && props.path) {
        void loadCachedCommitFileContent(git, props.repoRoot, props.oid, props.path, parentIdx).then((nextContent) => {
          if (disposed) return;
          singleContent.set(nextContent);
          error.set("");
        }).catch((err) => {
          if (disposed) return;
          error.set(errorMessage(err, "Could not load commit diff."));
        }).finally(() => {
          if (!disposed) loading.set(false);
        });
        return;
      }
      void loadCachedCommit(git, props.repoRoot, props.oid, parentIdx).then((next) => {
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

  const ready = computed(() => useSingleFileRpc ? singleContent() !== null : detail() !== null);
  const shortOid = computed(() => detail()?.commit.short ?? props.oid.slice(0, 7));
  const targetPath = computed(() => props.path ?? detail()?.files[0]?.path ?? null);
  const targetFile = computed(() => detail()?.files.find((f) => f.path === targetPath()) ?? null);
  const patch = computed(() => {
    if (useSingleFileRpc) {
      const raw = singleContent()?.patch ?? "";
      return isBinaryPatch(raw) ? "" : raw;
    }
    const item = detail();
    const path = targetPath();
    if (!item) return "";
    return path ? patchForFile(item.patch, path) : item.patch;
  });
  const fullTexts = computed(() => {
    if (!useSingleFileRpc || !patch()) return null;
    const item = singleContent();
    if (!item || item.oldText == null || item.newText == null) return null;
    return { oldText: item.oldText, newText: item.newText };
  });
  const stats = computed(() => {
    if (useSingleFileRpc) {
      const raw = singleContent()?.patch ?? null;
      if (raw === null || !raw) return null;
      if (isBinaryPatch(raw)) return { additions: 0, deletions: 0, binary: true };
      const counts = patchLineStats(raw);
      return { ...counts, binary: false };
    }
    const item = detail();
    const file = targetFile();
    return item && file ? fileLineStats(file, item.patch) : null;
  });

  return <View class="h-full min-h-0 flex-col bg-terminal-background">
    <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-2.5">
      <Icon name="gitCommit" size={12} color={token("icon")} />
      <Type role="mono" family="mono" tone="subtle-foreground" class="shrink-0">{shortOid()}</Type>
      <If when={!!props.parentIndex && props.parentIndex > 0}>
        <View testID="commit-diff-parent-badge"
          class="shrink-0 rounded-(--radius-control) border border-border px-1.5 py-px">
          <Type role="caption" family="mono" tone="muted-foreground">{`vs P${props.parentIndex}`}</Type>
        </View>
      </If>
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
        overflow="ellipsis-middle">{targetPath() ?? detail()?.commit.subject ?? ""}</Type>
      <If when={!!props.onPrevFile || !!props.onNextFile}>
        <IconButton compact icon="chevronLeft" label="Previous changed file" testID="commit-diff-prev-file" tooltipPlacement="bottom"
          disabled={!props.onPrevFile} onPress={() => props.onPrevFile?.()} />
        <IconButton compact icon="chevron" label="Next changed file" testID="commit-diff-next-file" tooltipPlacement="bottom"
          disabled={!props.onNextFile} onPress={() => props.onNextFile?.()} />
        <View class="h-3.5 w-px bg-border/80" />
      </If>
      <IconButton compact icon="up" label="Previous change" testID="commit-diff-prev-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.previousHunk(); }} />
      <IconButton compact icon="down" label="Next change" testID="commit-diff-next-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.nextHunk(); }} />
      <IconButton compact icon={expandAll() ? "restore" : "maximize"}
        label={expandAll() ? "Collapse unchanged lines" : "Expand all lines"}
        testID="commit-diff-expand-all" tooltipPlacement="bottom"
        selected={expandAll()} disabled={!patch()}
        onPress={() => {
          const next = !expandAll();
          expandAll.set(next);
          if (next) mountedDiff?.expandAll();
          else mountedDiff?.collapseAll();
        }} />
      <If when={!!props.onToggleIgnoreWhitespace}>
        <Toggle testID="commit-diff-ignore-whitespace" accessibilityLabel="Ignore whitespace"
          pressed={props.ignoreWhitespace?.() ?? false}
          tooltip={<Hint placement="bottom">Ignore whitespace changes</Hint>}
          onChange={() => props.onToggleIgnoreWhitespace?.()}
          class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover aria-pressed:bg-control-selected focus-visible:ring-2 ring-ring">
          <Type role="caption" tone={props.ignoreWhitespace?.() ? "foreground" : "muted-foreground"}>
            Ignore WS
          </Type>
        </Toggle>
      </If>
      <If when={!!stats()}>
        <LineDelta additions={stats()!.additions} deletions={stats()!.deletions} binary={stats()!.binary} />
      </If>
      <If when={!!targetFile()}>
        <Text style={{
          fontFamily: monoFont(), fontSize: token("text-caption"),
          color: statusColor(targetFile()!.status),
        }}>{targetFile()!.status}</Text>
      </If>
      <If when={(!!props.path && !!props.onOpenFile) || !!props.onExport}>
        <View class="h-3.5 w-px bg-border/80" />
        <If when={!!props.path && !!props.onOpenFile}>
          <IconButton compact icon="file" label="Open source file" testID="commit-open-file" tooltipPlacement="bottom"
            onPress={() => props.onOpenFile?.()} />
        </If>
        <If when={!!props.onExport}>
          <IconButton compact icon="export" label="Export commit patch" testID="commit-tab-export" tooltipPlacement="bottom"
            disabled={props.canExport ? !props.canExport() : false} onPress={props.onExport!} />
        </If>
      </If>
    </View>
    <If when={loading() && !ready()}>
      <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Loading commit diff…</Type></View>
    </If>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-6"><Type role="body" tone="muted-foreground">{error()}</Type></View>
    </If>
    <If when={ready() && !error()}>
      <View class="min-h-0 flex-1 flex-col">
        <If when={!!patch()}>
          <View class="min-h-0 flex-1 flex-col" onWheel={scroll.onWheel}>
            <Each of={[`${props.oid}:${targetPath() ?? ""}:${props.layout()}:${fullTexts() ? "full" : "patch"}`]} key={(v) => v}>{() =>
              <DiffView testID={`commit-diff-${props.layout()}`}
                ref={(node) => { mountedDiff = node; scroll.attachRef(node); props.diffRef?.(node); }}
                oldValue={fullTexts()?.oldText}
                newValue={fullTexts()?.newText}
                language={fullTexts() ? (targetPath() ?? undefined) : undefined}
                patch={fullTexts() ? undefined : patch()}
                layout={props.layout()}
                expandAll={expandAll()}
                ignoreWhitespace={props.ignoreWhitespace?.() ?? false}
                softWrap contextLines={3}
                onLineNumberPress={props.onOpenFile ? ({ line }) => { if (line.number > 0) props.onOpenFile?.(line.number); } : undefined}
                onScroll={scroll.onScroll}
                fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
                class="min-h-0 flex-1" />
            }</Each>
          </View>
        </If>
        <If when={!patch()}>
          <View class="flex-1 items-center justify-center px-6">
            <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
          </View>
        </If>
      </View>
    </If>
  </View>;
}
