import { Clipboard, computed, signal, Text, token, untracked, View } from "nsh";
import { Button, type TreeEntry } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage, gitStatusColor, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import type { NotifyFn } from "../../shared/notify";
import { Type } from "../../shared/type";
import { VirtualTree } from "../../shared/VirtualTree";
import type { createChangesState } from "../../git/changes-state";
import type { GitChange, GitTransport } from "../../git/git-types";
import { RepositoryPicker } from "../../git/RepositoryPicker";
import type { Workspace } from "../../workspace/state";
import { ChangesCompareSection } from "./ChangesCompareSection";
import { CommitPanel, DiscardDialog, type DiscardConfirmTarget } from "./commit";
import type { GroupGitContext } from "./git-context";

export type ChangesState = ReturnType<typeof createChangesState>;

/** Compact left-sidebar view for Git Changes inside the unified group Editor. */
export function ChangesSidebar(props: {
  workspace: Workspace;
  gitCtx: GroupGitContext;
  git?: GitTransport;
  changes: () => ChangesState | null;
  preview: boolean;
  notify?: NotifyFn;
  activeWorktreeRoot?: () => string | null;
  hideBranchHeader?: () => boolean;
  compareBase?: () => { ref: string; label: string } | null;
  onSelectChange: (path: string) => void;
  onSelectCompareChange?: (path: string, baseOid: string) => void;
  onSelectCompareCommit?: (oid: string) => void;
  onOpenSource: (path: string) => void;
  onShowFileHistory?: (path: string) => void;
  onCompareWithBranch?: (path: string) => void;
  onMutated?: (affectedPaths?: readonly string[]) => void;
}) {
  const ctx = props.gitCtx;
  const viewMode = signal<"working" | "compare">("working");
  const mutating = signal(false);
  const discardTarget = signal<DiscardConfirmTarget | null>(null);
  const canCompare = () => !props.preview && !!props.git?.worktreeCompare && !!props.compareBase?.();
  const canWrite = () => !props.preview && !!props.git?.stagePaths && !!props.git?.unstagePaths;
  const effectiveViewMode = () => canCompare() ? viewMode() : "working";
  const effectiveSelected = () => props.activeWorktreeRoot?.() ?? ctx.selected();
  const notify: NotifyFn = (level, title, body) => props.notify?.(level, title, body);

  const showPicker = () =>
    ctx.catalog.scanning()
    || ctx.catalog.repositories().length > 1
    || ctx.preference().manual
    || !!ctx.addError()
    || !!ctx.catalog.error();

  const activeRepoRoot = (s: ChangesState | null) =>
    s?.status()?.root ?? props.activeWorktreeRoot?.() ?? ctx.selected() ?? null;

  const runStageOp = (s: ChangesState, op: "stage" | "unstage", paths: string[]) => {
    const git = props.git;
    const root = activeRepoRoot(s);
    const fn = op === "stage" ? git?.stagePaths : git?.unstagePaths;
    if (!fn || !root || untracked(mutating)) return;
    mutating.set(true);
    void fn(root, paths).then(() => {
      s.refresh({ rescan: false });
      props.onMutated?.(paths);
    }).catch((err) => {
      notify("error", op === "stage" ? "Stage failed" : "Unstage failed", errorMessage(err, "Git staging failed."));
    }).finally(() => {
      mutating.set(false);
    });
  };

  const requestDiscard = (items: readonly GitChange[]) => {
    const eligible = items.filter((c) => !c.conflicted);
    if (eligible.length === 0 || !props.git?.discardPaths) return;
    let trackedCount = 0;
    let untrackedCount = 0;
    for (const c of eligible) {
      if (c.untracked) untrackedCount++;
      else trackedCount++;
    }
    discardTarget.set({
      paths: eligible.map((c) => c.path),
      trackedCount,
      untrackedCount,
    });
  };

  const confirmDiscard = () => {
    const target = untracked(discardTarget);
    const s = untracked(props.changes);
    const root = activeRepoRoot(s);
    const fn = props.git?.discardPaths;
    if (!target || !s || !root || !fn || untracked(mutating)) return;
    mutating.set(true);
    void fn(root, target.paths, target.untrackedCount > 0).then((msg) => {
      discardTarget.set(null);
      s.refresh({ rescan: false });
      props.onMutated?.(target.paths);
      notify("info", "Rolled back changes", msg);
    }).catch((err) => {
      notify("error", "Rollback failed", errorMessage(err, "Could not roll back changes."));
    }).finally(() => {
      mutating.set(false);
    });
  };

  const renderItem = (state: ChangesState, expandedSet: () => ReadonlySet<string>) => (entry: TreeEntry) => {
    const testID = `change-${slugifyId(entry.id)}`;
    const visualDepth = Math.min(entry.depth, 6);
    if (entry.folder) {
      const open = () => expandedSet().has(entry.id);
      const folderPrefix = entry.id.startsWith("dir:") ? `${entry.id.slice(4)}/` : "";
      const folderChanges = () => folderPrefix
        ? state.changes().filter((c) => c.path.startsWith(folderPrefix))
        : [];
      const openFolderMenu = (at?: { x: number; y: number }) => {
        if (!canWrite()) return;
        const list = folderChanges();
        if (list.length === 0) return;
        const paths = list.map((c) => c.path);
        const anyUnstaged = list.some((c) => (c.unstaged || c.untracked || !c.staged) && !c.conflicted);
        const anyStaged = list.some((c) => c.staged);
        const anyDiscardable = list.some((c) => !c.conflicted);
        void Menu.popup([
          ...(anyUnstaged ? [{ label: `Stage Folder (${paths.length})`, symbol: "plus.circle", onSelect: () => runStageOp(state, "stage", paths) }] : []),
          ...(anyStaged ? [{ label: "Unstage Folder", symbol: "minus.circle", onSelect: () => runStageOp(state, "unstage", paths) }] : []),
          ...(anyDiscardable && props.git?.discardPaths ? [
            { type: "separator" as const },
            { label: "Rollback Folder Changes…", symbol: "arrow.uturn.backward", onSelect: () => requestDiscard(list) },
          ] : []),
        ], at);
      };
      return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}
        onContextMenu={(event) => openFolderMenu(event.pagePosition)}>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={pathBasename(entry.label, entry.label)} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{entry.label}</Type>
      </View>;
    }
    const item = () => state.tree().changes.get(entry.id);
    const fullyStaged = () => {
      const c = item();
      return !!c && c.staged && !c.unstaged && !c.untracked;
    };
    const partiallyStaged = () => {
      const c = item();
      return !!c && c.staged && (c.unstaged || c.untracked);
    };
    const openRowMenu = (at?: { x: number; y: number }) => {
      const target = item();
      if (!target) return;
      const writeItems = canWrite() && !target.conflicted
        ? [
          { type: "separator" as const },
          ...(!fullyStaged()
            ? [{ label: "Stage", symbol: "plus.circle", onSelect: () => runStageOp(state, "stage", [target.path]) }]
            : []),
          ...(target.staged
            ? [{ label: "Unstage", symbol: "minus.circle", onSelect: () => runStageOp(state, "unstage", [target.path]) }]
            : []),
          ...(props.git?.discardPaths
            ? [{
              label: target.untracked ? "Delete Untracked File…" : "Rollback Changes…",
              symbol: "arrow.uturn.backward",
              onSelect: () => requestDiscard([target]),
            }]
            : []),
        ]
        : [];
      void Menu.popup([
        { label: "Open Diff", symbol: "doc.text.magnifyingglass", onSelect: () => { state.select(entry.id); props.onSelectChange(target.path); } },
        { label: "Open Source File", symbol: "doc.text", onSelect: () => props.onOpenSource(target.path) },
        ...(props.onShowFileHistory ? [{ label: "Show File History", symbol: "clock.arrow.circlepath", onSelect: () => props.onShowFileHistory!(target.path) }] : []),
        ...(props.onCompareWithBranch ? [{ label: "Compare with Branch or Tag…", symbol: "arrow.triangle.branch", onSelect: () => props.onCompareWithBranch!(target.path) }] : []),
        ...writeItems,
        { type: "separator" as const },
        { label: "Copy Relative Path", symbol: "doc.on.doc", onSelect: () => { void Clipboard.writeText(target.path); } },
      ], at);
    };
    return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + visualDepth * 12 + (canWrite() ? 10 : 16), paddingRight: 8 }}
      onContextMenu={(event) => openRowMenu(event.pagePosition)}>
      <If when={canWrite() && !!item() && !item()!.conflicted}>
        <Button
          testID={`change-stage-${slugifyId(entry.id)}`}
          accessibilityLabel={fullyStaged() ? `Unstage ${entry.label}` : `Stage ${entry.label}`}
          selected={fullyStaged()}
          disabled={mutating()}
          tooltip={<Hint placement="right">{fullyStaged() ? "Staged (click to unstage)" : partiallyStaged() ? "Partially staged (click to stage all)" : "Unstaged (click to stage)"}</Hint>}
          onPress={() => {
            const target = item();
            if (!target) return;
            runStageOp(state, fullyStaged() ? "unstage" : "stage", [target.path]);
          }}
          class="h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border"
          classList={{
            "border-primary bg-primary": fullyStaged(),
            "border-primary/80 bg-primary/25": partiallyStaged(),
            "border-border hover:border-muted-foreground": !fullyStaged() && !partiallyStaged(),
          }}
        >
          <If when={fullyStaged()}>
            <Icon name="check" size={10} color={token("background")} />
          </If>
          <If when={partiallyStaged()}>
            <Icon name="minus" size={9} color={token("primary")} />
          </If>
        </Button>
      </If>
      <MaterialFileIcon path={item()?.path ?? entry.label} size={15} />
      <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis">{entry.label}</Type>
      <If when={!!item()}>
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: gitStatusColor(item()!.status),
        }}>{item()!.status}</Text>
      </If>
    </View>;
  };

  return <View testID="changes-sidebar" class="min-h-0 flex-1 flex-col">
    <If when={showPicker()}>
      <RepositoryPicker workspace={props.workspace} repositories={ctx.catalog.repositories} selected={effectiveSelected}
        manual={() => !props.activeWorktreeRoot?.() && ctx.preference().manual} scanning={ctx.catalog.scanning}
        error={() => ctx.addError() || ctx.catalog.error()}
        choose={ctx.choose} follow={ctx.follow} rescan={ctx.rescan} add={ctx.add} />
    </If>
    <If when={!!ctx.fetchError()}>
      <Type role="caption" tone="muted-foreground" class="border-b border-border px-3 py-1">{`Fetch failed: ${ctx.fetchError()}`}</Type>
    </If>
    <If when={!props.changes()}>
      <View class="flex-1 items-center justify-center gap-2 px-4">
        <Icon name="folder" size={18} />
        <Type role="body" tone="muted-foreground" class="text-center">
          {ctx.catalog.scanning()
            ? "Searching for repositories…"
            : effectiveSelected()
              ? "Selected repository is unavailable."
              : ctx.catalog.repositories().length > 0
                ? "Select a repository."
                : "No Git repository found."}
        </Type>
        <Button testID="git-empty-rescan"
          class="h-(--height-control) items-center justify-center rounded-(--radius-control) border border-border px-3 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring"
          onPress={ctx.rescan}>
          <Type role="label">Rescan</Type>
        </Button>
      </View>
    </If>
    <Each of={props.changes() ? [props.changes()!] : []} key={(state) => state.instanceId}>{(state) => {
      const s = state();
      const expandedSet = computed(() => new Set(s.expanded()));
      const showBranchHeader = () => !(props.hideBranchHeader?.() && !!s.status()?.repo && !s.failure());
      const conflictCount = () => s.changes().filter((c) => c.conflicted).length;
      const operationBannerText = () => {
        const op = s.status()?.operation;
        const conflicts = conflictCount();
        if (!op && conflicts === 0) return "";
        const opLabel = op ? `${op.charAt(0).toUpperCase()}${op.slice(1)} in progress` : "";
        const conflictLabel = conflicts > 0 ? `${conflicts} conflicted ${conflicts === 1 ? "file" : "files"}` : "";
        return [opLabel, conflictLabel].filter(Boolean).join(" · ");
      };
      return <View class="min-h-0 flex-1 flex-col">
        <If when={showBranchHeader()}>
          <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5">
            <Icon name="gitBranch" size={12} color={token("icon")} />
            <If when={!!s.status()?.repo}>
              <Type role="caption" family="mono" tone="foreground" class="min-w-0 flex-1" lines={1}
                overflow="ellipsis-middle"
                tooltip={s.status()?.root ? <Hint placement="bottom">{`Repository: ${s.status()!.root!}`}</Hint> : undefined}>
                {s.status()?.detached ? `HEAD@${s.status()?.branch ?? ""}` : s.status()?.branch ?? "—"}
              </Type>
              <If when={(s.status()?.ahead ?? 0) > 0 || (s.status()?.behind ?? 0) > 0}>
                <Type role="caption" tone="subtle-foreground">{`↑${s.status()?.ahead ?? 0} ↓${s.status()?.behind ?? 0}`}</Type>
              </If>
              <If when={!s.clean()}>
                <Type role="mono" tone="muted-foreground">{`${s.changes().length}`}</Type>
              </If>
            </If>
            <If when={!!s.status() && !s.status()!.repo && !s.failure()}>
              <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">No Git repository</Type>
            </If>
            <If when={!!s.failure()}>
              <Type role="caption" tone="destructive" class="min-w-0 flex-1">Git unavailable</Type>
            </If>
            <If when={props.preview}>
              <Type role="caption" tone="subtle-foreground">Preview</Type>
            </If>
          </View>
        </If>

        <If when={!!operationBannerText()}>
          <View testID="git-operation-banner"
            class="shrink-0 flex-row items-center gap-1.5 border-b border-border bg-notification-warning-muted px-2.5 py-1">
            <Icon name="alert" size={12} color={token("notification-warning")} />
            <Type role="caption" tone="foreground" class="min-w-0 flex-1 font-medium" lines={1}>
              {operationBannerText()}
            </Type>
            <If when={!props.preview && !!s.status()?.operation && !!props.git?.abortOperation}>
              <Button testID="git-operation-abort"
                disabled={mutating()}
                onPress={() => {
                  const root = activeRepoRoot(s);
                  const fn = props.git?.abortOperation;
                  if (!root || !fn || untracked(mutating)) return;
                  mutating.set(true);
                  void fn(root).then((msg) => {
                    s.refresh({ rescan: false });
                    props.onMutated?.();
                    notify("info", "Operation aborted", msg);
                  }).catch((err) => {
                    notify("error", "Abort failed", errorMessage(err, "Could not abort Git operation."));
                  }).finally(() => {
                    mutating.set(false);
                  });
                }}
                class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-chrome px-2 hover:bg-control-hover active:bg-control-pressed">
                <Type role="caption" tone="destructive">Abort</Type>
              </Button>
            </If>
          </View>
        </If>

        <If when={canCompare()}>
          <View testID="changes-review-mode-bar" class="h-7 shrink-0 flex-row items-center border-b border-border px-2">
            <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
              <Button testID="changes-mode-working" selected={effectiveViewMode() === "working"}
                onPress={() => viewMode.set("working")}
                class="h-5 items-center justify-center rounded-(--radius-control) px-2"
                classList={{ "bg-sidebar": effectiveViewMode() === "working" }}>
                <Type role="caption" tone={effectiveViewMode() === "working" ? "foreground" : "muted-foreground"}>
                  {`Working${s.changes().length > 0 ? ` (${s.changes().length})` : ""}`}
                </Type>
              </Button>
              <Button testID="changes-mode-base" selected={effectiveViewMode() === "compare"}
                onPress={() => viewMode.set("compare")}
                class="h-5 items-center justify-center rounded-(--radius-control) px-2"
                classList={{ "bg-sidebar": effectiveViewMode() === "compare" }}>
                <Type role="caption" tone={effectiveViewMode() === "compare" ? "foreground" : "muted-foreground"}>
                  {`vs ${props.compareBase?.()?.label ?? "main"}`}
                </Type>
              </Button>
            </View>
          </View>
        </If>

        <If when={effectiveViewMode() === "compare" && !!props.compareBase?.()}>
          <ChangesCompareSection
            git={props.git}
            repoRoot={() => s.status()?.root ?? ctx.selected() ?? ""}
            baseRef={() => props.compareBase?.()?.ref ?? ""}
            baseLabel={() => props.compareBase?.()?.label ?? "main"}
            refreshTick={ctx.refreshTick}
            onSelectFile={(path, baseOid) => props.onSelectCompareChange?.(path, baseOid)}
            onOpenSource={props.onOpenSource}
            onSelectCommit={(oid) => props.onSelectCompareCommit?.(oid)} />
        </If>

        <If when={effectiveViewMode() === "working"}>
          <If when={!s.status() && s.loading()}>
            <View class="flex-1 items-center justify-center px-4">
              <Type role="body" tone="muted-foreground">Loading changes…</Type>
            </View>
          </If>
          <If when={!!s.failure()}>
            <View class="flex-1 items-center justify-center gap-2 px-4">
              <Icon name="alert" size={18} color={token("destructive")} />
              <Type role="body" tone="muted-foreground" class="text-center">{s.failure()}</Type>
              <IconButton icon="refresh" label="Retry Git" onPress={s.refresh} />
            </View>
          </If>
          <If when={!s.failure() && s.status() && !s.status()!.repo}>
            <View class="flex-1 items-center justify-center gap-2 px-4">
              <Icon name="folder" size={18} />
              <Type role="body" tone="muted-foreground" class="text-center">No Git working tree in this folder.</Type>
            </View>
          </If>
          <If when={!s.failure() && !!s.status()?.repo && s.clean()}>
            <View class="flex-1 items-center justify-center gap-2 px-4">
              <Icon name="check" size={18} color={token("group-green")} />
              <Type role="body" tone="muted-foreground">Working tree clean.</Type>
            </View>
          </If>
          <If when={!s.failure() && !!s.status()?.repo && !s.clean()}>
            <If when={canWrite()}>
              <View testID="changes-staging-bar" class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border px-2.5">
                <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1 tabular-nums" lines={1}>
                  {`Staged ${s.counts().staged} / ${s.changes().length}`}
                </Type>
                <IconButton compact icon="plus" label="Stage all changes" testID="changes-stage-all"
                  tooltipPlacement="bottom"
                  disabled={mutating()}
                  onPress={() => runStageOp(s, "stage", [])} />
                <IconButton compact icon="minus" label="Unstage all changes" testID="changes-unstage-all"
                  tooltipPlacement="bottom"
                  disabled={mutating() || s.counts().staged === 0}
                  onPress={() => runStageOp(s, "unstage", [])} />
                <If when={!!props.git?.discardPaths}>
                  <IconButton compact icon="trash" label="Rollback all changes…" testID="changes-discard-all"
                    tooltipPlacement="bottom"
                    disabled={mutating() || s.changes().every((c) => c.conflicted)}
                    onPress={() => requestDiscard(s.changes())} />
                </If>
              </View>
            </If>
            <VirtualTree class="min-h-0 flex-1" listClass="py-1"
              accessibilityLabel="Changed files"
              items={s.tree().items} expanded={s.expanded()} selected={s.selected()}
              itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
              renderItem={renderItem(s, expandedSet)}
              onExpandedChange={({ expanded: next }) => s.expanded.set(next)}
              onSelectedChange={({ selected: id }) => {
                const item = s.tree().changes.get(id);
                if (!item) return;
                s.select(id);
                props.onSelectChange(item.path);
              }}
              onAction={({ id }) => {
                const item = s.tree().changes.get(id);
                if (item) props.onOpenSource(item.path);
              }} />
          </If>
          <If when={!props.preview && !s.failure() && !!s.status()?.repo && !!props.git?.commitChanges}>
            <CommitPanel
              git={props.git}
              repoRoot={() => activeRepoRoot(s)}
              changes={s.changes}
              counts={s.counts}
              notify={notify}
              onCommitted={() => {
                s.refresh({ rescan: false });
                props.onMutated?.();
              }}
            />
          </If>
        </If>
      </View>;
    }}</Each>
    <DiscardDialog
      target={discardTarget}
      busy={mutating}
      onConfirm={confirmDiscard}
      onCancel={() => discardTarget.set(null)}
    />
  </View>;
}
