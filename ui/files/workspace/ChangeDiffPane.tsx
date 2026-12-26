import { cleanup, effect, signal, token, untracked, View } from "nsh";
import { Button, DiffView, Toggle, type DiffHunk, type DiffLayout, type DiffViewRef } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import type { NotifyFn } from "../../shared/notify";
import { Type } from "../../shared/type";
import type { GitDiffContent, GitDiffMode, GitTransport } from "../../git/git-types";
import type { PinnedDiffMode } from "../../state";
import { scopedGit } from "../../git/scoped-git";
import { buildDiffHunkPatch } from "../git";
import { createDiffScrollTracker } from "./diff-scroll";

/** Self-contained working-tree diff tab for inspecting a changed file alongside source or other diffs. */
export function ChangeDiffPane(props: {
  git?: GitTransport;
  repoRoot: string;
  path: string;
  layout: () => DiffLayout;
  ignoreWhitespace?: () => boolean;
  onToggleIgnoreWhitespace?: () => void;
  onOpenSource?: (line?: number) => void;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  getScrollY?: () => number;
  onScrollChange?: (y: number) => void;
  revealLine?: () => { line: number; nonce: number } | null;
  onConsumeRevealLine?: (nonce: number) => void;
  diffRef?: (ref: DiffViewRef) => void;
  mode?: () => PinnedDiffMode;
  onMode?: (mode: PinnedDiffMode) => void;
  isUntracked?: () => boolean;
  isStaged?: () => boolean;
  isUnstaged?: () => boolean;
  canMutate?: () => boolean;
  onMutated?: (path: string) => void;
  notify?: NotifyFn;
  worktreeLabel?: string;
  baseOid?: () => string | null;
  baseLabel?: () => string;
  removed?: () => boolean;
  refreshTick: () => number;
  active: () => boolean;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const scroll = createDiffScrollTracker({ getScrollY: props.getScrollY, onScrollChange: props.onScrollChange });
  const localMode = signal<PinnedDiffMode>("head");
  const mode = () => props.mode ? props.mode() : localMode();
  const untrackedFile = () => props.isUntracked?.() ?? false;
  const resolvedBase = () => props.baseOid?.() ?? null;
  const effectiveMode = (): GitDiffMode => {
    const current = mode();
    if (current === "base") {
      const oid = resolvedBase();
      if (oid) return `base:${oid}`;
      return untrackedFile() ? "untracked" : "head";
    }
    return (untrackedFile() && current !== "staged") ? "untracked" : current;
  };
  const setMode = (next: PinnedDiffMode) => {
    if (props.onMode) props.onMode(next);
    else localMode.set(next);
  };
  const availableModes = (): readonly PinnedDiffMode[] =>
    resolvedBase() ? ["base", "head", "unstaged", "staged"] : ["head", "unstaged", "staged"];
  const content = signal<GitDiffContent>({ patch: "", oldText: null, newText: null });
  const patch = () => content().patch;
  const hasFullText = () => content().oldText != null && content().newText != null;
  const loading = signal(true);
  const error = signal("");
  const expandAll = signal(false);
  const hunkBusy = signal(false);
  const reloadNonce = signal(0);
  const mountedDiffSig = signal<DiffViewRef | null>(null);
  let mountedDiff: DiffViewRef | null = null;
  let disposed = false;
  let gen = 0;
  let loadedKey = "";
  cleanup(() => { disposed = true; gen++; mountedDiff = null; mountedDiffSig.set(null); scroll.dispose(); });

  const hunkActionCapabilities = () => {
    if (props.removed?.() || !(props.canMutate?.() ?? false) || !hasFullText() || !git?.applyPatch) {
      return { stage: false, unstage: false, rollback: false };
    }
    const em = effectiveMode();
    if (em === "unstaged") return { stage: true, unstage: false, rollback: true };
    if (em === "staged") return { stage: false, unstage: true, rollback: false };
    if (em === "head" && !untrackedFile()) {
      const staged = props.isStaged?.() ?? false;
      const unstaged = props.isUnstaged?.() ?? false;
      if (!staged && unstaged) return { stage: true, unstage: false, rollback: true };
      if (staged && !unstaged) return { stage: false, unstage: true, rollback: false };
      if (staged && unstaged) return { stage: false, unstage: false, rollback: true };
    }
    return { stage: false, unstage: false, rollback: false };
  };

  const applyDiffHunk = (hunk: DiffHunk, cached: boolean, reverse: boolean, title: string) => {
    const snap = untracked(content);
    if (!git?.applyPatch || snap.oldText == null || snap.newText == null || untracked(hunkBusy)) return;
    const hunkPatch = buildDiffHunkPatch(props.path, snap.oldText, snap.newText, hunk);
    hunkBusy.set(true);
    void git.applyPatch(props.repoRoot, hunkPatch, cached, reverse).then((msg) => {
      if (disposed) return;
      reloadNonce.update((n) => n + 1);
      props.onMutated?.(props.path);
      props.notify?.("info", title, msg);
    }).catch((err) => {
      if (disposed) return;
      props.notify?.("error", `${title} failed`, errorMessage(err, "Could not apply hunk."));
    }).finally(() => {
      if (!disposed) hunkBusy.set(false);
    });
  };

  effect(() => {
    const requestMode = effectiveMode();
    const tick = props.refreshTick();
    const manual = reloadNonce();
    const isActive = props.active();
    const isRemoved = props.removed?.() ?? false;
    if (isRemoved) {
      untracked(() => { loading.set(false); });
      return;
    }
    // Skip periodic background refreshes for inactive diff tabs; catch up once activated.
    if (!isActive && loadedKey !== "") return;
    const nextKey = `${requestMode}:${tick}:${manual}`;
    if (nextKey === loadedKey) return;
    loadedKey = nextKey;
    if (!git) {
      loading.set(false);
      error.set("Git is unavailable.");
      return;
    }
    const tokenId = ++gen;
    untracked(() => {
      loading.set(true);
      const request = git.diffContent
        ? git.diffContent(props.repoRoot, props.path, requestMode)
        : git.diff(props.repoRoot, props.path, requestMode).then((value): GitDiffContent => ({
          patch: value,
          oldText: null,
          newText: null,
        }));
      void request.then((value) => {
        if (disposed || tokenId !== gen) return;
        content.set(value);
        error.set("");
      }).catch((err) => {
        if (disposed || tokenId !== gen) return;
        if (props.removed?.()) return;
        content.set({ patch: "", oldText: null, newText: null });
        error.set(errorMessage(err, "Git diff failed."));
      }).finally(() => {
        if (!disposed && tokenId === gen) loading.set(false);
      });
    });
  });

  effect(() => {
    const req = props.revealLine?.();
    const node = mountedDiffSig();
    if (!req || !node || loading() || !patch() || !props.active()) return;
    untracked(() => {
      scroll.cancelRestore();
      node.revealLine("new", req.line, { path: props.path, vertical: "center" });
      props.onConsumeRevealLine?.(req.nonce);
    });
  });

  return <View class="h-full min-h-0 flex-col">
    <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-3">
      <If when={!!props.worktreeLabel}>
        <View testID="changes-diff-worktree-badge" class="shrink-0 flex-row items-center gap-1">
          <Icon name="gitBranch" size={11} color={token("primary")} />
          <Type role="caption" family="mono" tone="muted-foreground" lines={1}>{props.worktreeLabel!}</Type>
          <Type role="caption" tone="subtle-foreground">/</Type>
        </View>
      </If>
      <MaterialFileIcon path={props.path} size={14} />
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
        overflow="ellipsis-middle">{props.path}</Type>
      <If when={untrackedFile()}>
        <Type testID="changes-diff-untracked-badge" role="caption" tone="git-added">Untracked</Type>
      </If>
      <If when={!!props.onPrevFile || !!props.onNextFile}>
        <IconButton compact icon="chevronLeft" label="Previous changed file" testID="diff-prev-file" tooltipPlacement="bottom"
          disabled={!props.onPrevFile} onPress={() => props.onPrevFile?.()} />
        <IconButton compact icon="chevron" label="Next changed file" testID="diff-next-file" tooltipPlacement="bottom"
          disabled={!props.onNextFile} onPress={() => props.onNextFile?.()} />
        <View class="h-3.5 w-px bg-border/80" />
      </If>
      <IconButton compact icon="up" label="Previous change" testID="diff-prev-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.previousHunk(); }} />
      <IconButton compact icon="down" label="Next change" testID="diff-next-hunk" tooltipPlacement="bottom"
        disabled={!patch()} onPress={() => { void mountedDiff?.nextHunk(); }} />
      <IconButton compact icon={expandAll() ? "restore" : "maximize"}
        label={expandAll() ? "Collapse unchanged lines" : "Expand all lines"}
        testID="diff-expand-all" tooltipPlacement="bottom"
        selected={expandAll()} disabled={!patch()}
        onPress={() => {
          const next = !expandAll();
          expandAll.set(next);
          if (next) mountedDiff?.expandAll();
          else mountedDiff?.collapseAll();
        }} />
      <If when={!!props.onToggleIgnoreWhitespace}>
        <Toggle testID="diff-ignore-whitespace" accessibilityLabel="Ignore whitespace"
          pressed={props.ignoreWhitespace?.() ?? false}
          tooltip={<Hint placement="bottom">Ignore whitespace changes</Hint>}
          onChange={() => props.onToggleIgnoreWhitespace?.()}
          class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover aria-pressed:bg-control-selected focus-visible:ring-2 ring-ring">
          <Type role="caption" tone={props.ignoreWhitespace?.() ? "foreground" : "muted-foreground"}>
            Ignore WS
          </Type>
        </Toggle>
      </If>
      <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
        <Each of={availableModes()}>{(item) =>
          <Button testID={`diff-scope-${item()}`} selected={mode() === item()} onPress={() => setMode(item())}
            class="h-5 items-center justify-center rounded-(--radius-control) px-2"
            classList={{ "bg-sidebar": mode() === item() }}>
            <Type role="caption" tone={mode() === item() ? "foreground" : "muted-foreground"}>
              {item() === "base"
                ? `vs ${props.baseLabel?.() ?? "main"}`
                : item() === "head"
                  ? "HEAD"
                  : item() === "unstaged"
                    ? "Unstaged"
                    : "Staged"}
            </Type>
          </Button>}</Each>
      </View>
      <If when={!!props.onOpenSource}>
        <View class="h-3.5 w-px bg-border/80" />
        <IconButton compact icon="file" label="Open source file" testID="changes-open-file" tooltipPlacement="bottom"
          onPress={() => props.onOpenSource?.()} />
      </If>
    </View>
    <If when={!!props.removed?.()}>
      <View testID="changes-diff-worktree-removed" class="shrink-0 flex-row items-center gap-2 border-b border-border bg-notification-warning-muted px-3 py-1.5">
        <Icon name="alert" size={12} color={token("notification-warning")} />
        <Type role="caption" tone="foreground">This worktree was removed. Showing the last loaded diff.</Type>
      </View>
    </If>
    <If when={!!error() && !props.removed?.()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
      </View>
    </If>
    <If when={!error() && loading() && !patch()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading patch…</Type>
      </View>
    </If>
    <If when={!error() && !loading() && !patch()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">
          {untrackedFile() && mode() === "staged"
            ? "No staged changes for this untracked file."
            : "No text diff for this file."}
        </Type>
      </View>
    </If>
    <If when={!error() && !!patch()}>
      <View class="min-h-0 flex-1 flex-col" onWheel={scroll.onWheel}>
        <Each of={[`${props.path}:${effectiveMode()}:${props.layout()}:${hasFullText() ? "full" : "patch"}`]} key={(v) => v}>{() =>
          <DiffView testID={`changes-diff-${props.layout()}`}
            ref={(node) => {
              mountedDiff = node;
              scroll.attachRef(node, { skipRestore: !!untracked(() => props.revealLine?.()) });
              mountedDiffSig.set(node);
              props.diffRef?.(node);
            }}
            oldValue={hasFullText() ? content().oldText! : undefined}
            newValue={hasFullText() ? content().newText! : undefined}
            language={hasFullText() ? props.path : undefined}
            patch={hasFullText() ? undefined : patch()}
            layout={props.layout()}
            expandAll={expandAll()}
            ignoreWhitespace={props.ignoreWhitespace?.() ?? false}
            softWrap contextLines={3}
            renderHunkActions={(() => {
              const caps = hunkActionCapabilities();
              if (!caps.stage && !caps.unstage && !caps.rollback) return undefined;
              return (hunk: DiffHunk) => <View class="flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-popover/95 px-1 py-0.5">
                <If when={caps.stage}>
                  <Button testID={`diff-hunk-stage-${hunk.index}`} disabled={hunkBusy()}
                    onPress={() => applyDiffHunk(hunk, true, false, "Staged hunk")}
                    class="h-5 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover active:bg-control-pressed">
                    <Type role="caption" tone="git-added">Stage</Type>
                  </Button>
                </If>
                <If when={caps.unstage}>
                  <Button testID={`diff-hunk-unstage-${hunk.index}`} disabled={hunkBusy()}
                    onPress={() => applyDiffHunk(hunk, true, true, "Unstaged hunk")}
                    class="h-5 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover active:bg-control-pressed">
                    <Type role="caption" tone="foreground">Unstage</Type>
                  </Button>
                </If>
                <If when={caps.rollback}>
                  <Button testID={`diff-hunk-rollback-${hunk.index}`} disabled={hunkBusy()}
                    onPress={() => applyDiffHunk(hunk, false, true, "Rolled back hunk")}
                    class="h-5 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover active:bg-control-pressed">
                    <Type role="caption" tone="destructive">Rollback</Type>
                  </Button>
                </If>
              </View>;
            })()}
            onLineNumberPress={props.onOpenSource ? ({ line }) => { if (line.number > 0) props.onOpenSource?.(line.number); } : undefined}
            onScroll={scroll.onScroll}
            fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
            class="min-h-0 flex-1" />
        }</Each>
      </View>
    </If>
  </View>;
}
