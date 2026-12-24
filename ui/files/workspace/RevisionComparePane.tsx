import { cleanup, computed, effect, signal, token, untracked, View } from "nsh";
import { DiffView, Toggle, type DiffLayout, type DiffViewRef } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { GitDiffContent, GitTransport } from "../../git/git-types";
import { LineDelta, patchLineStats } from "../../git/HistoryPanel";
import { scopedGit } from "../../git/scoped-git";
import { createDiffScrollTracker } from "./diff-scroll";

function isBinaryPatch(patch: string): boolean {
  return patch.includes("\nBinary files ") || patch.startsWith("Binary files ") || patch.includes("\nGIT binary patch");
}

/**
 * Self-contained diff tab comparing `path` between `baseRef` and `headRef`
 * (or against the live working tree when `headRef` is empty).
 */
export function RevisionComparePane(props: {
  git?: GitTransport;
  repoRoot: string;
  baseRef: string;
  headRef: string;
  baseLabel: string;
  headLabel: string;
  path: string;
  layout: () => DiffLayout;
  ignoreWhitespace?: () => boolean;
  onToggleIgnoreWhitespace?: () => void;
  onOpenSource?: (line?: number) => void;
  getScrollY?: () => number;
  onScrollChange?: (y: number) => void;
  refreshTick: () => number;
  active: () => boolean;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const scroll = createDiffScrollTracker({ getScrollY: props.getScrollY, onScrollChange: props.onScrollChange });
  const content = signal<GitDiffContent | null>(null);
  const loading = signal(true);
  const error = signal("");
  const expandAll = signal(false);
  let mountedDiff: DiffViewRef | null = null;
  let disposed = false;
  let gen = 0;
  let loadedKey = "";
  cleanup(() => { disposed = true; gen++; scroll.dispose(); });

  effect(() => {
    const tick = props.headRef ? 0 : props.refreshTick();
    const isActive = props.active();
    if (!isActive && loadedKey !== "") return;
    const nextKey = `${props.baseRef}\0${props.headRef}\0${props.path}\0${tick}`;
    if (nextKey === loadedKey) return;
    loadedKey = nextKey;
    if (!git?.compareFileContent) {
      loading.set(false);
      error.set("Git revision comparison is unavailable.");
      return;
    }
    const tokenId = ++gen;
    untracked(() => {
      loading.set(true);
      void git.compareFileContent!(props.repoRoot, props.baseRef, props.headRef, props.path).then((next) => {
        if (disposed || tokenId !== gen) return;
        content.set(next);
        error.set("");
      }).catch((err) => {
        if (disposed || tokenId !== gen) return;
        content.set(null);
        error.set(errorMessage(err, "Could not compare revisions."));
      }).finally(() => {
        if (!disposed && tokenId === gen) loading.set(false);
      });
    });
  });

  const patch = computed(() => {
    const raw = content()?.patch ?? "";
    return isBinaryPatch(raw) ? "" : raw;
  });
  const fullTexts = computed(() => {
    const item = content();
    if (!item || !patch() || item.oldText == null || item.newText == null) return null;
    return { oldText: item.oldText, newText: item.newText };
  });
  const stats = computed(() => {
    const raw = content()?.patch ?? null;
    if (raw === null || !raw) return null;
    if (isBinaryPatch(raw)) return { additions: 0, deletions: 0, binary: true };
    return { ...patchLineStats(raw), binary: false };
  });

  return <View testID="revision-compare-pane" class="h-full min-h-0 flex-col bg-terminal-background">
    <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5">
      <Icon name="gitBranch" size={12} color={token("primary")} />
      <View testID="revision-compare-range" class="shrink-0 flex-row items-center gap-1 rounded-(--radius-control) border border-border px-1.5 py-px">
        <Type role="caption" family="mono" tone="muted-foreground">{props.baseLabel}</Type>
        <Type role="caption" tone="subtle-foreground">→</Type>
        <Type role="caption" family="mono" tone="foreground">{props.headLabel}</Type>
      </View>
      <MaterialFileIcon path={props.path} size={14} />
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
        overflow="ellipsis-middle">{props.path}</Type>
      <If when={!!stats()}>
        <LineDelta additions={stats()!.additions} deletions={stats()!.deletions} binary={stats()!.binary} />
      </If>
      <IconButton compact icon="up" label="Previous change" testID="compare-diff-prev-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.previousHunk(); }} />
      <IconButton compact icon="down" label="Next change" testID="compare-diff-next-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.nextHunk(); }} />
      <IconButton compact icon={expandAll() ? "restore" : "maximize"}
        label={expandAll() ? "Collapse unchanged lines" : "Expand all lines"}
        testID="compare-diff-expand-all" tooltipPlacement="bottom"
        selected={expandAll()} disabled={!patch()}
        onPress={() => {
          const next = !expandAll();
          expandAll.set(next);
          if (next) mountedDiff?.expandAll();
          else mountedDiff?.collapseAll();
        }} />
      <If when={!!props.onToggleIgnoreWhitespace}>
        <Toggle testID="compare-diff-ignore-whitespace" accessibilityLabel="Ignore whitespace"
          pressed={props.ignoreWhitespace?.() ?? false}
          tooltip={<Hint placement="bottom">Ignore whitespace changes</Hint>}
          onChange={() => props.onToggleIgnoreWhitespace?.()}
          class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover aria-pressed:bg-control-selected focus-visible:ring-2 ring-ring">
          <Type role="caption" tone={props.ignoreWhitespace?.() ? "foreground" : "muted-foreground"}>
            Ignore WS
          </Type>
        </Toggle>
      </If>
      <If when={!!props.onOpenSource}>
        <View class="h-3.5 w-px bg-border/80" />
        <IconButton compact icon="file" label="Open source file" testID="compare-open-file" tooltipPlacement="bottom"
          onPress={() => props.onOpenSource?.()} />
      </If>
    </View>
    <If when={loading() && content() === null}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Comparing revisions…</Type>
      </View>
    </If>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
      </View>
    </If>
    <If when={!error() && content() !== null && !patch()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground">
          {stats()?.binary ? "Binary file differs between revisions." : "No differences between these revisions."}
        </Type>
      </View>
    </If>
    <If when={!error() && !!patch()}>
      <View class="min-h-0 flex-1 flex-col" onWheel={scroll.onWheel}>
        <Each of={[`${props.baseRef}:${props.headRef}:${props.path}:${props.layout()}:${fullTexts() ? "full" : "patch"}`]} key={(v) => v}>{() =>
          <DiffView testID={`compare-diff-${props.layout()}`}
            ref={(node) => { mountedDiff = node; scroll.attachRef(node); }}
            oldValue={fullTexts()?.oldText}
            newValue={fullTexts()?.newText}
            language={fullTexts() ? props.path : undefined}
            patch={fullTexts() ? undefined : patch()}
            layout={props.layout()}
            expandAll={expandAll()}
            ignoreWhitespace={props.ignoreWhitespace?.() ?? false}
            softWrap contextLines={3}
            onLineNumberPress={props.onOpenSource ? ({ line }) => { if (line.number > 0) props.onOpenSource?.(line.number); } : undefined}
            onScroll={scroll.onScroll}
            fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
            class="min-h-0 flex-1" />
        }</Each>
      </View>
    </If>
  </View>;
}
