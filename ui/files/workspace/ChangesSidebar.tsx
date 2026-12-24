import { Clipboard, computed, signal, Text, token, View } from "nsh";
import { Button, type TreeEntry } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { gitStatusColor, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { VirtualTree } from "../../shared/VirtualTree";
import type { createChangesState } from "../../git/changes-state";
import type { GitTransport } from "../../git/git-types";
import { RepositoryPicker } from "../../git/RepositoryPicker";
import type { Workspace } from "../../workspace/state";
import { ChangesCompareSection } from "./ChangesCompareSection";
import type { GroupGitContext } from "./git-context";

export type ChangesState = ReturnType<typeof createChangesState>;

/** Compact left-sidebar view for Git Changes inside the unified group Editor. */
export function ChangesSidebar(props: {
  workspace: Workspace;
  gitCtx: GroupGitContext;
  git?: GitTransport;
  changes: () => ChangesState | null;
  preview: boolean;
  activeWorktreeRoot?: () => string | null;
  hideBranchHeader?: () => boolean;
  compareBase?: () => { ref: string; label: string } | null;
  onSelectChange: (path: string) => void;
  onSelectCompareChange?: (path: string, baseOid: string) => void;
  onSelectCompareCommit?: (oid: string) => void;
  onOpenSource: (path: string) => void;
  onShowFileHistory?: (path: string) => void;
  onCompareWithBranch?: (path: string) => void;
}) {
  const ctx = props.gitCtx;
  const viewMode = signal<"working" | "compare">("working");
  const canCompare = () => !props.preview && !!props.git?.worktreeCompare && !!props.compareBase?.();
  const effectiveViewMode = () => canCompare() ? viewMode() : "working";
  const effectiveSelected = () => props.activeWorktreeRoot?.() ?? ctx.selected();
  const showPicker = () =>
    ctx.catalog.scanning()
    || ctx.catalog.repositories().length > 1
    || ctx.preference().manual
    || !!ctx.addError()
    || !!ctx.catalog.error();

  const renderItem = (state: ChangesState, expandedSet: () => ReadonlySet<string>) => (entry: TreeEntry) => {
    const testID = `change-${slugifyId(entry.id)}`;
    const visualDepth = Math.min(entry.depth, 6);
    if (entry.folder) {
      const open = () => expandedSet().has(entry.id);
      return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={pathBasename(entry.label, entry.label)} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{entry.label}</Type>
      </View>;
    }
    const item = () => state.tree().changes.get(entry.id);
    const openRowMenu = (at?: { x: number; y: number }) => {
      const target = item();
      if (!target) return;
      void Menu.popup([
        { label: "Open Diff", symbol: "doc.text.magnifyingglass", onSelect: () => { state.select(entry.id); props.onSelectChange(target.path); } },
        { label: "Open Source File", symbol: "doc.text", onSelect: () => props.onOpenSource(target.path) },
        ...(props.onShowFileHistory ? [{ label: "Show File History", symbol: "clock.arrow.circlepath", onSelect: () => props.onShowFileHistory!(target.path) }] : []),
        ...(props.onCompareWithBranch ? [{ label: "Compare with Branch or Tag…", symbol: "arrow.triangle.branch", onSelect: () => props.onCompareWithBranch!(target.path) }] : []),
        { type: "separator" as const },
        { label: "Copy Relative Path", symbol: "doc.on.doc", onSelect: () => { void Clipboard.writeText(target.path); } },
      ], at);
    };
    return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + visualDepth * 12 + 16, paddingRight: 8 }}
      onContextMenu={(event) => openRowMenu(event.pagePosition)}>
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
        </If>
      </View>;
    }}</Each>
  </View>;
}
