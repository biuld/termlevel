import { Clipboard, Scroll, signal, Text, token, View } from "nsh";
import { Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { DialogKeys, Hint, IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { fullDate, RefChip } from "../../git/HistoryPanel/common";
import { CommitChangedFiles, LineDelta } from "../../git/HistoryPanel/CommitChangedFiles";
import type { HistoryController } from "./HistorySidebar";

/** Right-aligned toolbar buttons rendered in DockArea's tab bar for the wide History tab. */
export function HistoryTabToolbar(props: {
  history: () => HistoryController | null;
  preview: boolean;
  inspectorOpen: () => boolean;
  onToggleInspector: () => void;
}) {
  const canExport = () => {
    const h = props.history();
    return !props.preview && !!h && !h.state.exporting() && h.state.repo()
      && h.state.selectedOids().length > 0 && !!h.state.props.git.exportPatch;
  };
  return <>
    <IconButton icon="search" label="Search commits" testID="history-search-open" tooltipPlacement="bottom"
      selected={!!props.history()?.state.searchOpen()}
      onPress={() => {
        const h = props.history();
        if (!h) return;
        if (h.state.searchOpen()) {
          h.state.searchOpen.set(false);
          h.state.query.set("");
        } else {
          h.state.searchOpen.set(true);
        }
      }} />
    <IconButton icon="export" label="Export selected commit patch" testID="history-export-patch" tooltipPlacement="bottom"
      disabled={!canExport()} onPress={() => { void props.history()?.actions.exportSelectedPatch(); }} />
    <IconButton icon="refresh" label="Refresh history" testID="history-tab-refresh" tooltipPlacement="bottom"
      onPress={() => props.history()?.data.refresh()} />
    <IconButton icon="sidebarRight" label={props.inspectorOpen() ? "Hide commit inspector" : "Show commit inspector"}
      testID="history-toggle-inspector" tooltipPlacement="bottom" selected={props.inspectorOpen()}
      onPress={props.onToggleInspector} />
  </>;
}

/**
 * Wide Zed-style Git History tab hosted inside the right-hand `DockArea`:
 * spacious Commit Graph table on the left/center + collapsible Commit Detail
 * inspector (metadata + Changed files tree) on the right.
 */
export function HistoryTabPane(props: {
  history: () => HistoryController | null;
  preview: boolean;
  inspectorOpen: () => boolean;
  onCloseInspector: () => void;
  onInspectFileDiff: (path: string) => void;
}) {
  const inspectorWidth = signal(310);

  return <View testID="history-tab-pane" class="h-full min-h-0 flex-col bg-terminal-background">
    <If when={!props.history()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Icon name="gitCommit" size={18} />
        <Type role="body" tone="muted-foreground">Git history is unavailable.</Type>
      </View>
    </If>
    <If when={props.history()}>{(ctrl) => {
      const { state, data, actions, views } = ctrl();
      const {
        cwd, status, commits, detail, selectedFile, detailLoading, exporting,
        query, searchOpen, loading, failure, repo, filtered, opError,
        selectedRefs, selectedRefCount, commitStats,
      } = state;
      const { refresh } = data;
      const { exportSelectedPatch, openHistoryFile } = actions;
      const { CommitPane } = views;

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
          <If when={searchOpen()}>
            <View class="shrink-0 flex-row items-center gap-1.5 border-b border-border bg-sidebar px-3 py-1.5">
              <DialogKeys dismiss={() => { searchOpen.set(false); query.set(""); }} />
              <View class="h-(--height-control) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-sidebar-border bg-search-surface px-2">
                <Icon name="search" size={12} color={token("muted-foreground")} />
                <Input testID="history-search" value={query()} onChange={({ value }) => query.set(value)} autoFocus
                  placeholder="Search commits…" accessibilityLabel="Search loaded commits"
                  class="h-full min-w-0 flex-1 text-(length:--text-body) text-foreground" />
                <If when={!!query()}>
                  <Type role="caption" tone="muted-foreground" tooltip={<Hint>Matches in loaded commits</Hint>}>
                    {`${filtered().length}/${commits().length}`}
                  </Type>
                </If>
                <IconButton icon="close" label="Close commit search" testID="history-search-close"
                  onPress={() => { searchOpen.set(false); query.set(""); }} />
              </View>
            </View>
          </If>

          <If when={!props.inspectorOpen()}>
            <View class="min-h-0 flex-1 flex-col">
              <CommitPane />
            </View>
          </If>
          <If when={props.inspectorOpen()}>
            <ResizablePanelGroup axis="horizontal" class="min-h-0 flex-1"
              handleClass={resizeHandleClass} handleAccessibilityLabel="Resize commit graph and inspector">
              <ResizablePanel minSize={300}>
                <View class="h-full min-h-0 flex-col">
                  <CommitPane />
                </View>
              </ResizablePanel>
              <ResizablePanel size={inspectorWidth()} minSize={220} maxSize={460}
                onResize={({ size }) => inspectorWidth.set(size)}>
                <View testID="history-commit-inspector" class="h-full min-h-0 flex-col border-l border-border bg-sidebar">
                  <View class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border px-2.5">
                    <If when={!!detail()}>
                      <Type role="mono" family="mono" tone="muted-foreground">{detail()!.commit.short}</Type>
                      <IconButton icon="copy" label="Copy commit hash"
                        onPress={() => { void Clipboard.writeText(detail()!.commit.oid); }} />
                      <IconButton icon="export" label="Export commit patch" testID="history-detail-export-patch"
                        disabled={props.preview || exporting() || !state.props.git.exportPatch}
                        onPress={() => { void exportSelectedPatch([detail()!.commit.oid]); }} />
                      <If when={!!commitStats()}>
                        <LineDelta testID="history-commit-stats"
                          additions={commitStats()!.additions} deletions={commitStats()!.deletions} />
                      </If>
                    </If>
                    <If when={!detail()}>
                      <Type role="label" tone="muted-foreground">Commit</Type>
                    </If>
                    <View class="flex-1" />
                    <IconButton icon="close" label="Close commit inspector" testID="history-close-inspector"
                      onPress={props.onCloseInspector} />
                  </View>

                  <If when={!detail() && !detailLoading()}>
                    <View class="flex-1 items-center justify-center gap-1.5 px-4">
                      <Icon name="gitCommit" size={16} />
                      <Type role="caption" tone="muted-foreground" class="text-center">Select a commit to inspect its message and changed files.</Type>
                    </View>
                  </If>
                  <If when={detailLoading() && !detail()}>
                    <View class="flex-1 items-center justify-center">
                      <Type role="caption" tone="muted-foreground">Loading commit…</Type>
                    </View>
                  </If>
                  <If when={detail()}>{(item) =>
                    <View class="min-h-0 flex-1 flex-col">
                      <Scroll class="max-h-[42%] shrink-0" contentClass="flex-col gap-1.5 px-3 py-2.5">
                        <View class="flex-row items-center gap-1.5">
                          <Type role="label" class="min-w-0 flex-1" lines={1}>{item().commit.author}</Type>
                          <Type role="caption" tone="subtle-foreground" class="shrink-0" lines={1}>{fullDate(item().commit.timestamp)}</Type>
                        </View>
                        <If when={selectedRefs().length > 0}>
                          <View class="flex-row flex-wrap items-center gap-1">
                            <Each of={selectedRefs().slice(0, 8)}>{(ref) => <RefChip label={ref()} />}</Each>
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
                          onSelectFile={(path) => {
                            selectedFile.set(path);
                            props.onInspectFileDiff(path);
                          }}
                          onOpenFile={openHistoryFile} />
                      </View>
                    </View>
                  }</If>
                </View>
              </ResizablePanel>
            </ResizablePanelGroup>
          </If>
        </If>
      </View>;
    }}</If>
  </View>;
}
