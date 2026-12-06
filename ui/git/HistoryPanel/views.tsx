import { Canvas, Clipboard, List, token, View } from "nsh";
import { Button, type TreeEntry } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Action, createScrollTooltipHandler, dismissTooltipsOnScroll, Hint, IconButton } from "../../shared/controls";
import { slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";

import type { GraphRow } from "../commit-graph";
import type { GitWorktree } from "../git-types";
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT, pathName, formatDate, drawGraph, RefChip } from "./common";
import type { HistoryState } from "./state";
import type { HistoryData } from "./data";
import type { HistoryActions } from "./actions";

export function createHistoryViews(state: HistoryState, data: HistoryData, actions: HistoryActions) {
  const {
    props, branchesByRef, worktreesByBranch, commits, hasMore, logTruncated,
    selectedOid, selectedOids, selectedOidSet, exporting,
    commitWidth, scrollOffset, hasContentFilter, query, selectedWorktree, expanded, logLoading, loadingMore,
    logError, graphClipped, visibleGraph, columnWidths,
  } = state;
  const { loadMore } = data;
  const {
    setHistoryScope, checkoutBranch, openBranchDialog, openDeleteDialog, openWorktreeDialog,
    selectBranchItem, selectCommit, toggleCommitSelection, clearMultiSelection,
    exportSelectedPatch, copySelectedPatch,
  } = actions;

  const renderBranchItem = (entry: TreeEntry) => {
    const visualDepth = Math.min(entry.depth, 6);
    const guides = Array.from({ length: visualDepth }, (_, idx) => idx);
    if (entry.folder) {
      const open = () => expanded().includes(entry.id);
      const isSection = entry.id.startsWith("group:");
      const icon = isSection
        ? (entry.id === "group:tags" ? "gitTag" : "gitBranch")
        : "folder";
      return <View testID={`history-folder-${slugifyId(entry.id)}`}
        class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 14, paddingRight: 8 }}>
        <Each of={guides}>{(level) =>
          <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
            style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
        }</Each>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <Icon name={icon} size={12} color={token("icon")} />
        <Type role={isSection ? "label" : "body"}
          tone={isSection ? "muted-foreground" : "muted-foreground"}
          class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
          {entry.label}
        </Type>
      </View>;
    }
    const fullName = entry.id.slice("branch:".length);
    const branch = () => branchesByRef().get(fullName);
    const holder = () => {
      const name = branch()?.name;
      return name ? worktreesByBranch().get(name) : undefined;
    };
    const openBranchMenu = (at?: { x: number; y: number }) => {
      const b = branch();
      if (!b) return;
      const held = holder();
      const canCheckoutThis = !props.preview && !b.current && b.kind !== "tag" && (!held || held.current);
      const canDeleteThis = !props.preview && b.kind === "local" && !b.current && !held;
      void Menu.popup([
        ...(b.kind !== "tag" ? [{
          label: `Checkout ${b.name}`,
          disabled: !canCheckoutThis,
          onSelect: () => checkoutBranch(b.fullName),
        }] : []),
        ...(props.onOpenHistoryTab ? [{
          label: "Open history",
          onSelect: () => props.onOpenHistoryTab?.(),
        }] : []),
        {
          label: `Filter history by ${b.name}`,
          onSelect: () => {
            setHistoryScope(b.fullName);
            props.onOpenHistoryTab?.();
          },
        },
        { type: "separator" as const },
        {
          label: `New branch from ${b.name}…`,
          disabled: props.preview,
          onSelect: () => openBranchDialog(b.fullName),
        },
        ...(b.kind === "local" ? [{
          label: "New worktree from this branch…",
          disabled: props.preview,
          onSelect: () => {
            selectBranchItem(entry.id);
            openWorktreeDialog();
          },
        }] : []),
        ...(b.kind === "local" ? [
          { type: "separator" as const },
          {
            label: `Delete ${b.name}`,
            destructive: true,
            disabled: !canDeleteThis,
            onSelect: () => {
              selectBranchItem(entry.id);
              openDeleteDialog();
            },
          },
        ] : []),
      ], at);
    };
    return <View testID={`history-branch-${slugifyId(fullName)}`}
      class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + visualDepth * 14, paddingRight: 8 }}
      onContextMenu={(event) => openBranchMenu(event.pagePosition)}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
      }</Each>
      <View style={{ width: 10 }} />
      <Icon name={branch()?.kind === "tag" ? "gitTag" : "gitBranch"} size={12}
        color={token(branch()?.current ? "primary" : "icon")} />
      <Type role="body"
        class={`min-w-0 flex-1 ${branch()?.current ? "font-medium" : ""}`}
        lines={1} overflow="ellipsis-middle">
        {entry.label}
      </Type>
      <If when={!!branch()?.current}><Icon name="check" size={11} color={token("primary")} /></If>
      <If when={!branch()?.current && !!holder()}><Icon name="gitWorktree" size={11} color={token("subtle-foreground")} /></If>
    </View>;
  };

  function WorktreeRowView(rowProps: { worktree: () => GitWorktree }) {
    const worktree = rowProps.worktree;
    const active = () => selectedWorktree() === worktree().path;
    return <Button testID={`worktree-${pathName(worktree().path)}`} accessibilityLabel={worktree().path}
      selected={active()}
      onPress={() => selectedWorktree.set(worktree().path)}
      class="h-[46px] flex-col justify-center rounded-(--radius-tab) px-2 hover:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
      <View class="w-full flex-row items-center gap-1.5">
        <Icon name="gitWorktree" size={12} color={token("icon")} />
        <Type role="body" class="min-w-0 flex-1" lines={1}>{pathName(worktree().path)}</Type>
        <If when={worktree().current}><Icon name="check" size={11} color={token("primary")} /></If>
        <If when={!!worktree().locked}><Icon name="lock" size={10} color={token("subtle-foreground")} /></If>
      </View>
      <View class="w-full flex-row items-center gap-1.5 pl-[18px]">
        <Icon name="gitBranch" size={10} color={token("subtle-foreground")} />
        <Type role="caption" family="mono" tone="subtle-foreground" class="min-w-0 flex-1" lines={1}>
          {worktree().branch ?? (worktree().detached ? "detached" : "—")}
        </Type>
        <If when={worktree().main}><Type role="caption" tone="subtle-foreground">main</Type></If>
      </View>
    </Button>;
  }

  function commitMenu(row: GraphRow, event: { pagePosition: { x: number; y: number } }) {
    const inSelection = selectedOidSet().has(row.commit.oid);
    const targetOids = inSelection && selectedOids().length > 1 ? undefined : [row.commit.oid];
    const count = targetOids ? 1 : selectedOids().length;
    void Menu.popup([
      {
        label: count > 1 ? `Export ${count} commits as patch…` : "Export patch…",
        disabled: props.preview || exporting() || !props.git.exportPatch,
        onSelect: () => { void exportSelectedPatch(targetOids); },
      },
      {
        label: count > 1 ? `Copy patch for ${count} commits` : "Copy patch",
        disabled: props.preview || exporting() || !props.git.formatPatch,
        onSelect: () => { void copySelectedPatch(targetOids); },
      },
      { type: "separator" },
      {
        label: inSelection ? "Remove from selection" : "Add to selection",
        disabled: inSelection && selectedOids().length <= 1,
        onSelect: () => toggleCommitSelection(row.commit.oid),
      },
      { type: "separator" },
      { label: "Copy commit hash", onSelect: () => { void Clipboard.writeText(row.commit.oid); } },
      { label: "Copy subject", onSelect: () => { void Clipboard.writeText(row.commit.subject); } },
      { type: "separator" },
      {
        label: "New branch from this commit…",
        disabled: props.preview,
        onSelect: () => openBranchDialog(row.commit.oid),
      },
    ], event.pagePosition);
  }

  function CommitRowView(rowProps: { row: () => GraphRow }) {
    // SHA is stable while decorations and graph metadata can change.
    const row = rowProps.row;
    const primary = () => selectedOid() === row().commit.oid;
    const picked = () => selectedOidSet().has(row().commit.oid);
    const multi = () => selectedOids().length > 1;
    const widths = columnWidths;
    const compact = () => widths().compact;
    const rowHeight = () => compact() ? COMPACT_ROW_HEIGHT : ROW_HEIGHT;
    const extraRefs = () => Math.max(0, (row().commit.refCount ?? row().commit.refs.length) - 2);
    const extraRefsHint = () => {
      const hidden = row().commit.refs.slice(2);
      return hidden.length ? hidden.join("\n") : "Select this commit to inspect all references.";
    };
    const showCompactDate = () => row().commit.refs.length === 0 || widths().width >= 320;
    return <View class="w-full" onContextMenu={(event) => commitMenu(row(), event)}>
      <View testID={`history-commit-row-${row().commit.short}`} class="w-full">
        <View testID={`history-commit-${row().commit.short}`}
          role="button"
          accessibilityLabel={`${row().commit.short} ${row().commit.subject}`}
          accessibilityState={{ selected: picked() }}
          onPress={(event) => selectCommit(row().commit.oid, event.modifiers)}
          style={{ height: rowHeight() }}
          class={`relative w-full shrink-0 flex-row items-center border-b border-border ${primary() ? "bg-primary/20" : picked() ? "bg-primary/12" : ""} hover:bg-tab-selected active:bg-control-pressed`}>
          <If when={multi() && picked()}>
            <View class="absolute bottom-0 left-0 top-0 w-0.5 bg-primary" style={{ pointerEvents: "none" }} />
          </If>
          <Canvas style={{ width: widths().graph, height: rowHeight() }}
            draw={(cx, size) => drawGraph(cx, size, row(), visibleGraph().maxLanes, !hasContentFilter(), compact() ? 15 : size.height / 2)} />
          <If when={compact()}>
            <View class="min-w-0 flex-1 flex-col justify-center gap-0.5 pl-1 pr-2.5">
              <Type role="body" class="min-w-0" lines={1}>{row().commit.subject}</Type>
              <View class="min-w-0 flex-row items-center gap-1.5">
                <If when={row().commit.refs.length > 0}>
                  <View class="min-w-0 shrink flex-row items-center gap-1">
                    <Each of={row().commit.refs.slice(0, 2)}>{(ref) => <RefChip label={ref()} />}</Each>
                    <If when={extraRefs() > 0}>
                      <Type role="caption" tone="subtle-foreground" class="shrink-0"
                        tooltip={<Hint>{extraRefsHint()}</Hint>}>{`+${extraRefs()}`}</Type>
                    </If>
                  </View>
                </If>
                <View class="min-w-0 flex-1" />
                <Type role="mono" family="mono" tone="subtle-foreground" class="shrink-0" lines={1}>{row().commit.short}</Type>
                <If when={showCompactDate()}>
                  <Type role="caption" tone="subtle-foreground" class="shrink-0" lines={1}>{formatDate(row().commit.timestamp)}</Type>
                </If>
              </View>
            </View>
          </If>
          <If when={!compact()}>
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5 px-2">
              <Type role="body" class="min-w-0 flex-1" lines={1}>{row().commit.subject}</Type>
              <View class="min-w-0 max-w-[45%] shrink flex-row items-center gap-1">
                <Each of={row().commit.refs.slice(0, 2)}>{(ref) => <RefChip label={ref()} compact />}</Each>
                <If when={extraRefs() > 0}>
                  <Type role="caption" tone="subtle-foreground" class="shrink-0"
                    tooltip={<Hint>{extraRefsHint()}</Hint>}>{`+${extraRefs()}`}</Type>
                </If>
              </View>
            </View>
            <If when={widths().author > 0}>
              <View style={{ width: widths().author }} class="shrink-0 px-2">
                <Type role="body" lines={1}>{row().commit.author}</Type>
              </View>
            </If>
            <If when={widths().date > 0}>
              <View style={{ width: widths().date }} class="shrink-0 px-2">
                <Type role="caption" tone="subtle-foreground" lines={1}>{formatDate(row().commit.timestamp)}</Type>
              </View>
            </If>
            <If when={widths().hash > 0}>
              <View style={{ width: widths().hash }} class="shrink-0 px-2">
                <Type role="mono" family="mono" tone="subtle-foreground" lines={1}>{row().commit.short}</Type>
              </View>
            </If>
          </If>
        </View>
      </View>
    </View>;
  }

  function CommitPane() {
    const rowHeight = () => columnWidths().compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT;
    return <View class="min-h-0 flex-1 flex-col"
      onLayout={({ bounds }) => {
        const next = Math.round(bounds.size.width);
        if (commitWidth() !== next) commitWidth.set(next);
      }}>
      <If when={!!logError()}>
        <View class="shrink-0 border-b border-border bg-notification-error-muted px-3 py-1">
          <Type role="caption" tone="foreground">{logError()}</Type>
        </View>
      </If>
      <If when={selectedOids().length > 1}>
        <View testID="history-selection-bar" class="shrink-0 flex-row items-center gap-2 border-b border-border bg-sidebar px-3 py-1.5">
          <Type role="label" class="min-w-0 flex-1">{`${selectedOids().length} commits selected`}</Type>
          <Action primary testID="history-selection-export"
            disabled={props.preview || exporting() || !props.git.exportPatch}
            onPress={() => { void exportSelectedPatch(); }}>
            {exporting() ? "Exporting…" : "Export patch…"}
          </Action>
          <Action testID="history-selection-copy"
            disabled={props.preview || exporting() || !props.git.formatPatch}
            onPress={() => { void copySelectedPatch(); }}>
            Copy patch
          </Action>
          <IconButton icon="close" label="Clear commit selection" testID="history-selection-clear"
            onPress={clearMultiSelection} />
        </View>
      </If>
      <If when={!columnWidths().compact}>
        <View class="h-[26px] shrink-0 flex-row items-center border-b border-border">
          <View style={{ width: columnWidths().graph }} />
          <View class="min-w-0 flex-1 px-2"><Type role="label">Commit</Type></View>
          <If when={columnWidths().author > 0}>
            <View style={{ width: columnWidths().author }} class="shrink-0 px-2"><Type role="label">Author</Type></View>
          </If>
          <If when={columnWidths().date > 0}>
            <View style={{ width: columnWidths().date }} class="shrink-0 px-2"><Type role="label">Date</Type></View>
          </If>
          <If when={columnWidths().hash > 0}>
            <View style={{ width: columnWidths().hash }} class="shrink-0 px-2"><Type role="label">Hash</Type></View>
          </If>
        </View>
      </If>
      <If when={hasContentFilter()}>
        <View class="shrink-0 px-3 py-1"><Type role="caption" tone="subtle-foreground">Connections are hidden while filtering commits.</Type></View>
      </If>
      <If when={graphClipped()}>
        <View class="shrink-0 px-3 py-1"><Type role="caption" tone="subtle-foreground">Wide graph: lanes beyond 24 share the last column. Select a branch to narrow the history.</Type></View>
      </If>
      <If when={visibleGraph().rows.length > 0}>
        <List testID="history-commits" accessibilityLabel="Commit history"
          class="min-h-0 flex-1" each={visibleGraph().rows} keyExtractor={row => row.commit.oid}
          estimatedItemSize={rowHeight()}
          initialScrollIndex={Math.min(Math.floor(scrollOffset() / rowHeight()), Math.max(0, visibleGraph().rows.length - 1))}
          onWheel={dismissTooltipsOnScroll}
          onScroll={createScrollTooltipHandler()}
          onScrollEnd={({ offset }) => scrollOffset.set(Math.max(0, offset.y))}
          footer={() => <View>
            <If when={hasMore()}>
              <Button testID="history-load-more" disabled={loadingMore()} onPress={() => { void loadMore(); }}
                class="h-8 w-full shrink-0 items-center justify-center border-t border-border hover:bg-tab-hover">
                <Type role="caption" tone="muted-foreground">{loadingMore() ? "Loading more commits…" : "Load more commits"}</Type>
              </Button>
            </If>
          </View>}>
          {(row) => <CommitRowView row={row} />}
        </List>
      </If>
      <If when={visibleGraph().rows.length === 0}>
        <View class="flex-1 items-center justify-center gap-2 py-8">
          <Type role="heading">{logLoading() ? "Loading commits…" : commits().length ? "No matching commits." : "No commits yet."}</Type>
          <Type role="body" tone="muted-foreground">
            {commits().length ? hasMore() ? "Search covers loaded commits. Load more to extend it." : "Clear the search to see the history." : "Commit something in a terminal first."}
          </Type>
          <If when={hasContentFilter() && hasMore()}>
            <Button testID="history-load-more-empty" disabled={loadingMore()} onPress={() => { void loadMore(); }}
              class="h-(--height-control) rounded-(--radius-control) px-3 hover:bg-control-hover focus-visible:ring-2 ring-ring">
              <Type role="label">{loadingMore() ? "Loading…" : "Load more commits"}</Type>
            </Button>
          </If>
        </View>
      </If>
      <If when={logTruncated()}>
        <View class="shrink-0 border-t border-border px-3 py-1">
          <Type role="caption" tone="subtle-foreground">The log was capped by Git output limits.</Type>
        </View>
      </If>
    </View>;
  }

  return { renderBranchItem, WorktreeRowView, CommitPane };
}
