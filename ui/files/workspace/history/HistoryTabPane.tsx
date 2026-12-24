import { Clipboard, Scroll, signal, token, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { createScrollTooltipHandler, dismissTooltipsOnScroll, IconButton, resizeHandleClass } from "../../../shared/controls";
import { FloatingFilterBar } from "../../../shared/FindBar";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import { CommitChangedFiles, fullDate, LineDelta, RefChip } from "../../../git/HistoryPanel";
import { HistoryFilterBar } from "./HistoryFilterBar";
import type { HistoryController } from "./HistorySidebar";

/**
 * Wide Zed-style Git History tab hosted inside the right-hand `DockArea`:
 * spacious Commit Graph table on the left/center + collapsible Commit Detail
 * inspector (metadata + Changed files tree) on the right.
 */
export function HistoryTabPane(props: {
  history: () => HistoryController | null;
  preview: boolean;
  inspectorOpen: () => boolean;
  onToggleInspector?: () => void;
  inspectorWidth: () => number;
  onInspectorWidth: (width: number) => void;
  onCloseInspector: () => void;
  onInspectFileDiff: (path: string, parentIndex?: number) => void;
}) {
  const graphWidth = signal(0);

  return <View testID="history-tab-pane" class="h-full min-h-0 flex-col bg-terminal-background">
    <If when={!props.history()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Icon name="gitCommit" size={18} />
        <Type role="body" tone="muted-foreground">Git history is unavailable.</Type>
      </View>
    </If>
    <Each of={props.history() ? [props.history()!] : []} key={(ctrl) => ctrl.instanceId}>{(ctrl) => {
      const { state, data, actions, views } = ctrl();
      const {
        cwd, status, commits, detail, mergeParentIndex, selectedFile, detailLoading, exporting,
        query, pickaxeMode, searchOpen, loading, logLoading, failure, repo, filtered, filterCountText, opError,
        selectedRefs, selectedRefCount, refKinds, commitStats,
      } = state;
      const { refresh, loadDetail } = data;
      const { exportSelectedPatch } = actions;
      const { CommitPane } = views;
      const detailFailed = () => {
        const current = detail();
        return !!current && !!current.error && !current.commit.timestamp && current.files.length === 0;
      };

      return <View class="h-full min-h-0 flex-col">
        <If when={!status() && loading()}>
          <View class="flex-1 items-center justify-center">
            <Type role="body" tone="muted-foreground">Loading history…</Type>
          </View>
        </If>
        <If when={!!failure()}>
          <View class="flex-1 items-center justify-center gap-2 px-6">
            <Icon name="alert" size={18} color={token("destructive")} />
            <Type role="body" tone="muted-foreground" class="text-center">{failure()}</Type>
            <IconButton icon="refresh" label="Retry Git" onPress={refresh} />
          </View>
        </If>
        <If when={!failure() && status() && !repo()}>
          <View class="flex-1 items-center justify-center gap-2 px-6">
            <Icon name="folder" size={18} />
            <Type role="body" tone="muted-foreground" class="text-center">No Git working tree in this folder.</Type>
            <Type role="caption" family="mono" tone="subtle-foreground" lines={1}>{cwd()}</Type>
          </View>
        </If>
        <If when={!failure() && repo()}>
          <If when={!!opError()}>
            <View class="shrink-0 border-b border-border bg-notification-error-muted px-3 py-1">
              <Type role="caption" tone="foreground">{opError()}</Type>
            </View>
          </If>

          {(() => {
            const renderGraph = () => (
              <View class="relative min-h-0 flex-1 flex-col"
                onLayout={({ bounds }) => {
                  if (graphWidth() !== bounds.size.width) graphWidth.set(bounds.size.width);
                }}>
                <HistoryFilterBar state={state} actions={actions}
                  trailing={() => <>
                    <IconButton compact icon="search" label="Search commits" testID="history-search-open" tooltipPlacement="bottom"
                      selected={searchOpen()}
                      onPress={() => {
                        if (searchOpen()) {
                          searchOpen.set(false);
                          query.set("");
                        } else {
                          searchOpen.set(true);
                        }
                      }} />
                    <If when={!!props.onToggleInspector}>
                      <IconButton compact icon="sidebarRight" label={props.inspectorOpen() ? "Hide commit inspector" : "Show commit inspector"}
                        testID="history-toggle-inspector" tooltipPlacement="bottom" selected={props.inspectorOpen()}
                        onPress={props.onToggleInspector!} />
                    </If>
                  </>} />
                <If when={logLoading() && commits().length > 0}>
                  <View testID="history-refreshing" class="h-0.5 shrink-0 bg-primary/60" />
                </If>
                <CommitPane />
                <If when={searchOpen()}>
                  <FloatingFilterBar
                    paneWidth={graphWidth()}
                    maxWidth={340}
                    query={query()}
                    placeholder={pickaxeMode() ? "Search added/removed code (-S)…" : "Search commits or SHA…"}
                    accessibilityLabel="Search commits"
                    countText={query() ? filterCountText() : ""}
                    countTooltip="Matching commits"
                    noMatches={!!query() && filtered().length === 0 && !logLoading()}
                    autoFocus
                    testIDs={{
                      root: "history-search-bar",
                      input: "history-search",
                      count: "history-search-count",
                      close: "history-search-close",
                    }}
                    onQuery={(value) => query.set(value)}
                    onClose={() => { searchOpen.set(false); query.set(""); pickaxeMode.set(false); }} />
                </If>
              </View>
            );

            return <>
              <If when={!props.inspectorOpen()}>
                {renderGraph()}
              </If>
              <If when={props.inspectorOpen()}>
                <ResizablePanelGroup axis="horizontal" class="min-h-0 flex-1"
                  handleClass={resizeHandleClass} handleAccessibilityLabel="Resize commit graph and inspector">
                  <ResizablePanel minSize={300}>
                    <View class="h-full min-h-0 flex-col">
                      {renderGraph()}
                    </View>
                  </ResizablePanel>
                  <ResizablePanel size={props.inspectorWidth()} minSize={220} maxSize={460}
                    onResize={({ size }) => props.onInspectorWidth(size)}>
                <View testID="history-commit-inspector" class="h-full min-h-0 flex-col border-l border-border bg-sidebar">
                  <View class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border px-2.5">
                    <If when={!!detail()}>
                      <Type role="mono" family="mono" tone="muted-foreground">{detail()!.commit.short}</Type>
                      <IconButton compact icon="copy" label="Copy commit hash"
                        onPress={() => { void Clipboard.writeText(detail()!.commit.oid); }} />
                      <IconButton compact icon="export" label="Export commit patch" testID="history-detail-export-patch"
                        disabled={props.preview || exporting() || detailFailed() || !state.props.git.exportPatch}
                        onPress={() => { void exportSelectedPatch([detail()!.commit.oid]); }} />
                      <If when={!!commitStats() && !detailFailed()}>
                        <LineDelta testID="history-commit-stats"
                          additions={commitStats()!.additions} deletions={commitStats()!.deletions} />
                      </If>
                    </If>
                    <If when={!detail()}>
                      <Type role="label" tone="muted-foreground">Commit</Type>
                    </If>
                    <View class="flex-1" />
                    <IconButton compact icon="close" label="Close commit inspector" testID="history-close-inspector"
                      onPress={props.onCloseInspector} />
                  </View>

                  <If when={!detail() && !detailLoading()}>
                    <View class="flex-1 items-center justify-center gap-1.5 px-4">
                      <Icon name="gitCommit" size={16} />
                      <Type role="caption" tone="muted-foreground" class="text-center">Select a commit to inspect its message and changed files.</Type>
                    </View>
                  </If>
                  <If when={detailLoading() && (!detail() || detailFailed())}>
                    <View class="flex-1 items-center justify-center">
                      <Type role="caption" tone="muted-foreground">Loading commit…</Type>
                    </View>
                  </If>
                  <If when={detailFailed() && !detailLoading()}>
                    <View testID="history-detail-error" class="flex-1 items-center justify-center gap-2 px-4">
                      <Icon name="alert" size={16} color={token("destructive")} />
                      <Type role="caption" tone="muted-foreground" class="text-center">{detail()!.error!}</Type>
                      <IconButton icon="refresh" label="Retry commit" testID="history-detail-retry"
                        onPress={() => { void loadDetail(); }} />
                    </View>
                  </If>
                  <If when={!detailFailed() ? detail() : null}>{(item) =>
                    <View class="min-h-0 flex-1 flex-col">
                      <Scroll class="max-h-[42%] shrink-0" contentClass="flex-col gap-1.5 px-3 py-2.5"
                        onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
                        <View class="flex-row items-center gap-1.5">
                          <Type role="label" class="min-w-0 flex-1" lines={1}>{item().commit.author}</Type>
                          <Type role="caption" tone="subtle-foreground" class="shrink-0" lines={1}>{fullDate(item().commit.timestamp)}</Type>
                        </View>
                        <If when={selectedRefs().length > 0}>
                          <View class="flex-row flex-wrap items-center gap-1">
                            <Each of={selectedRefs().slice(0, 8)}>{(ref) => <RefChip label={ref()} kind={refKinds().get(ref())} />}</Each>
                            <If when={selectedRefCount() > 8}>
                              <Type role="caption" tone="subtle-foreground">{`+${selectedRefCount() - 8}`}</Type>
                            </If>
                          </View>
                        </If>
                        <Type role="body" class="font-medium" lines={4}>{item().commit.subject}</Type>
                        <If when={!!item().body}>
                          <Type role="caption" tone="muted-foreground">{item().body}</Type>
                        </If>
                        <If when={!!item().error}>
                          <Type role="caption" tone="foreground">{item().error!}</Type>
                        </If>
                      </Scroll>
                      <View class="min-h-0 flex-1 flex-col">
                        <CommitChangedFiles
                          detail={detail}
                          selectedFile={selectedFile}
                          commitStats={commitStats}
                          viewMode={state.props.workspace.settings.changedFilesView}
                          parentIndex={mergeParentIndex}
                          onSelectParent={(idx) => mergeParentIndex.set(idx)}
                          loading={detailLoading}
                          onSelectFile={(path) => {
                            selectedFile.set(path);
                          }}
                          onOpenDiff={(path) => {
                            selectedFile.set(path);
                            props.onInspectFileDiff(path, mergeParentIndex());
                          }} />
                      </View>
                    </View>
                  }</If>
                </View>
              </ResizablePanel>
              </ResizablePanelGroup>
              </If>
            </>;
          })()}
        </If>
      </View>;
    }}</Each>
  </View>;
}
