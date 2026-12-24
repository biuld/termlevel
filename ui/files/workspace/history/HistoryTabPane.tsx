import { cleanup, Clipboard, computed, effect, Scroll, signal, token, untracked, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Action, createScrollTooltipHandler, dismissTooltipsOnScroll, IconButton, resizeHandleClass } from "../../../shared/controls";
import { FloatingFilterBar } from "../../../shared/FindBar";
import { errorMessage } from "../../../shared/format";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import type { GitCommitDetail, GitRevisionCompare } from "../../../git/git-types";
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
  onInspectCompareDiff?: (baseOid: string, headOid: string, path: string) => void;
  onOpenSourceFile?: (path: string) => void;
  onShowFileHistory?: (path: string) => void;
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
        selectedOidsOrdered, selectedRefs, selectedRefCount, refKinds, commitStats,
      } = state;
      const { refresh, loadDetail } = data;
      const { exportSelectedPatch, clearMultiSelection } = actions;
      const { CommitPane } = views;
      const comparePair = computed<[string, string] | null>(() => {
        if (!state.props.git.compareRevisions) return null;
        const ordered = selectedOidsOrdered();
        return ordered.length === 2 ? [ordered[0]!, ordered[1]!] : null;
      });
      const compareResult = signal<GitRevisionCompare | null>(null);
      const compareLoading = signal(false);
      const compareError = signal("");
      const compareSelectedFile = signal<string | null>(null);
      let compareGen = 0;
      let compareAlive = true;
      cleanup(() => { compareAlive = false; compareGen++; });

      effect(() => {
        const pair = comparePair();
        const root = cwd();
        if (!pair || !state.props.git.compareRevisions) {
          untracked(() => {
            compareResult.set(null);
            compareError.set("");
            compareLoading.set(false);
          });
          return;
        }
        const tokenId = ++compareGen;
        untracked(() => {
          compareLoading.set(true);
          compareError.set("");
          void state.props.git.compareRevisions!(root, pair[0], pair[1]).then((res) => {
            if (!compareAlive || tokenId !== compareGen) return;
            if (res.error) {
              compareError.set(res.error);
              compareResult.set(null);
            } else {
              compareResult.set(res);
              compareSelectedFile.set(res.files[0]?.path ?? null);
            }
          }).catch((err) => {
            if (!compareAlive || tokenId !== compareGen) return;
            compareError.set(errorMessage(err, "Could not compare commits."));
            compareResult.set(null);
          }).finally(() => {
            if (compareAlive && tokenId === compareGen) compareLoading.set(false);
          });
        });
      });

      const compareSyntheticDetail = computed<GitCommitDetail | null>(() => {
        const pair = comparePair();
        const res = compareResult();
        if (!pair || !res) return null;
        return {
          commit: {
            oid: `${pair[0]}..${pair[1]}`,
            short: `${pair[0].slice(0, 7)}..${pair[1].slice(0, 7)}`,
            parents: [],
            author: "",
            email: "",
            timestamp: 0,
            refs: [],
            subject: "",
          },
          body: "",
          files: res.files,
          additions: res.additions,
          deletions: res.deletions,
          patch: "",
          truncated: res.truncated,
          error: null,
        };
      });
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
                  <If when={!!comparePair()}>
                    {() => {
                      const pair = comparePair()!;
                      return <View testID="history-compare-inspector" class="h-full min-h-0 flex-col">
                        <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5">
                          <Icon name="diffUnified" size={12} color={token("primary")} />
                          <Type role="mono" family="mono" tone="foreground">
                            {`${pair[0].slice(0, 7)} → ${pair[1].slice(0, 7)}`}
                          </Type>
                          <If when={!!compareResult()}>
                            <LineDelta additions={compareResult()!.additions} deletions={compareResult()!.deletions} />
                          </If>
                          <View class="flex-1" />
                          <Action testID="history-compare-single" onPress={clearMultiSelection}>Single</Action>
                          <IconButton compact icon="close" label="Close commit inspector" testID="history-close-inspector"
                            onPress={props.onCloseInspector} />
                        </View>
                        <If when={compareLoading() && !compareResult()}>
                          <View class="flex-1 items-center justify-center">
                            <Type role="caption" tone="muted-foreground">Comparing commits…</Type>
                          </View>
                        </If>
                        <If when={!!compareError() && !compareLoading()}>
                          <View class="flex-1 items-center justify-center px-4">
                            <Type role="caption" tone="muted-foreground" class="text-center">{compareError()}</Type>
                          </View>
                        </If>
                        <If when={!!compareSyntheticDetail()}>
                          <View class="min-h-0 flex-1 flex-col">
                            <CommitChangedFiles
                              testPrefix="history-compare-file"
                              detail={compareSyntheticDetail}
                              selectedFile={compareSelectedFile}
                              commitStats={() => compareResult() ? { additions: compareResult()!.additions, deletions: compareResult()!.deletions } : null}
                              viewMode={state.props.workspace.settings.changedFilesView}
                              loading={compareLoading}
                              onSelectFile={(path) => compareSelectedFile.set(path)}
                              onOpenDiff={(path) => {
                                compareSelectedFile.set(path);
                                props.onInspectCompareDiff?.(pair[0], pair[1], path);
                              }}
                              onContextMenu={(file, event) => {
                                void Menu.popup([
                                  { label: "Open Compare Diff", onSelect: () => { compareSelectedFile.set(file.path); props.onInspectCompareDiff?.(pair[0], pair[1], file.path); } },
                                  ...(props.onOpenSourceFile ? [{ label: "Open Current Source File", onSelect: () => props.onOpenSourceFile!(file.path) }] : []),
                                  ...(props.onShowFileHistory ? [{ label: "Show File History", onSelect: () => props.onShowFileHistory!(file.path) }] : []),
                                  { type: "separator" as const },
                                  { label: "Copy Relative Path", onSelect: () => { void Clipboard.writeText(file.path); } },
                                ], event.pagePosition);
                              }} />
                          </View>
                        </If>
                      </View>;
                    }}
                  </If>
                  <If when={!comparePair()}>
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
                          }}
                          onContextMenu={(file, event) => {
                            void Menu.popup([
                              { label: "Open Commit Diff", onSelect: () => { selectedFile.set(file.path); props.onInspectFileDiff(file.path, mergeParentIndex()); } },
                              ...(props.onOpenSourceFile ? [{ label: "Open Current Source File", onSelect: () => props.onOpenSourceFile!(file.path) }] : []),
                              ...(props.onShowFileHistory ? [{ label: "Show File History", onSelect: () => props.onShowFileHistory!(file.path) }] : []),
                              { type: "separator" as const },
                              { label: "Copy Relative Path", onSelect: () => { void Clipboard.writeText(file.path); } },
                            ], event.pagePosition);
                          }} />
                      </View>
                    </View>
                  }</If>
                  </If>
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
