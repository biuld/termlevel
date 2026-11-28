import { Clipboard, Scroll, Text, token, View } from "nsh";
import { DiffView, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu } from "nsh/desktop";
import { IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";

import type { GitCommitFile } from "../git-types";
import { fullDate, RefChip, statusColor } from "./common";
import { CommitChangedFiles, LineDelta } from "./CommitChangedFiles";
import type { HistoryState } from "./state";
import type { HistoryActions } from "./actions";

export function createHistoryDetailViews(state: HistoryState, actions: HistoryActions) {
  const {
    props, detail, selectedFile, detailLoading, exporting,
    selectedRefs, selectedRefCount, selectedPatch, selectedFileInfo,
    commitStats, selectedFileStats,
  } = state;
  const { exportSelectedPatch, copySelectedPatch, openHistoryFile } = actions;

  function CommitInfo(infoProps: { compact: boolean }) {
    return <If when={detail()}>{(item) =>
      <View class={`min-h-0 flex-col gap-1.5 overflow-hidden px-3 py-2 ${infoProps.compact ? "shrink-0" : ""}`}>
        <Type role={infoProps.compact ? "body" : "title"} lines={infoProps.compact ? 1 : 2}>{item().commit.subject}</Type>
        <View class="flex-row items-center gap-1.5">
          <Type role="mono" family="mono" tone="subtle-foreground">{item().commit.short}</Type>
          <IconButton icon="copy" label="Copy commit hash" onPress={() => { void Clipboard.writeText(item().commit.oid); }} />
          <IconButton icon="export" label="Export commit patch" testID="history-detail-export-patch"
            disabled={props.preview || exporting() || !props.git.exportPatch}
            onPress={() => { void exportSelectedPatch([item().commit.oid]); }} />
          <If when={!!commitStats()}>
            <LineDelta testID="history-commit-stats" additions={commitStats()!.additions} deletions={commitStats()!.deletions} />
          </If>
          <If when={infoProps.compact}>
            <Type role="caption" tone="subtle-foreground" class="ml-auto" lines={1}>{fullDate(item().commit.timestamp)}</Type>
          </If>
        </View>
        <If when={!infoProps.compact}>
          <View class="flex-row items-center gap-1.5">
            <Type role="caption" tone="muted-foreground" lines={1}>{item().commit.author}</Type>
            <Type role="caption" tone="subtle-foreground" lines={1}>{fullDate(item().commit.timestamp)}</Type>
          </View>
        </If>
        <View class="flex-row flex-wrap items-center gap-1">
          <Each of={selectedRefs().slice(0, infoProps.compact ? 2 : 8)}>{(ref) => <RefChip label={ref()} />}</Each>
          <If when={selectedRefCount() > (infoProps.compact ? 2 : 8)}>
            <Type role="caption" tone="subtle-foreground">{`+${selectedRefCount() - (infoProps.compact ? 2 : 8)}`}</Type>
          </If>
        </View>
        <If when={!infoProps.compact && !!item().body}>
          <View class="mt-1">
            <Type role="caption" tone="muted-foreground" lines={4}>{item().body}</Type>
          </View>
        </If>
        <If when={!!item().error}>
          <Type role="caption" tone="foreground">{item().error!}</Type>
        </If>
      </View>
    }</If>;
  }

  function fileMenu(file: GitCommitFile, event: { pagePosition: { x: number; y: number } }) {
    void Menu.popup([
      { label: "Open in Files", onSelect: () => openHistoryFile(file.path) },
      { label: "Copy path", onSelect: () => { void Clipboard.writeText(file.path); } },
      { type: "separator" },
      {
        label: "Copy commit patch",
        disabled: props.preview || !props.git.formatPatch || !detail(),
        onSelect: () => { if (detail()) void copySelectedPatch([detail()!.commit.oid]); },
      },
    ], event.pagePosition);
  }

  function ChangedFiles() {
    return <CommitChangedFiles
      detail={detail}
      selectedFile={selectedFile}
      commitStats={commitStats}
      onSelectFile={(path) => selectedFile.set(path)}
      onOpenFile={openHistoryFile}
      onContextMenu={fileMenu} />;
  }

  function PatchPane(paneProps: { topBorder?: boolean; showOpenButton?: boolean } = {}) {
    return <If when={detail()}>{(item) =>
      <View class={`h-full min-h-0 flex-col ${paneProps.topBorder !== false ? "border-t border-border" : ""}`}>
        <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-3">
          <If when={!!selectedFile()} else={<Icon name="file" size={12} color={token("icon")} />}>
            <MaterialFileIcon path={selectedFile()!} size={14} />
          </If>
          <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
            {selectedFile() ?? "Commit patch"}
          </Type>
          <If when={!!selectedFileStats()}>
            <LineDelta additions={selectedFileStats()!.additions} deletions={selectedFileStats()!.deletions} binary={selectedFileStats()!.binary} />
          </If>
          <If when={!!selectedFileInfo()}>
            <If when={paneProps.showOpenButton !== false}>
              <IconButton icon="files" label="Open in Files" testID="history-open-file"
                onPress={() => openHistoryFile(selectedFileInfo()!.path)} />
            </If>
            <Text style={{
              fontFamily: monoFont(), fontSize: token("text-caption"),
              color: statusColor(selectedFileInfo()!.status),
            }}>{selectedFileInfo()!.status}</Text>
          </If>
        </View>
        <If when={!!selectedPatch()}>
          <DiffView patch={selectedPatch()} layout="unified" softWrap contextLines={3}
            fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
            class="min-h-0 flex-1" />
        </If>
        <If when={!selectedPatch()}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Type role="body" tone="muted-foreground" class="text-center">
              {selectedFile()
                ? "No text diff for this file. Open it in a terminal to inspect it."
                : item().commit.parents.length > 1
                  ? "Merge commit with no text diff against its first parent."
                  : "No text diff. Open the path in a terminal to inspect it."}
            </Type>
          </View>
        </If>
        <If when={item().truncated}>
          <View class="shrink-0 border-t border-border px-3 py-1">
            <Type role="caption" tone="subtle-foreground">Patch capped at 2 MB.</Type>
          </View>
        </If>
      </View>
    }</If>;
  }

  function DetailEmpty() {
    return <View class="flex-1 items-center justify-center gap-2 px-4">
      <Icon name="gitCommit" size={18} />
      <Type role="heading">Select a commit.</Type>
      <Type role="body" tone="muted-foreground" class="text-center">Its message, files and patch appear here.</Type>
    </View>;
  }

  function DetailLoadingState() {
    return <View class="flex-1 items-center justify-center">
      <Type role="body" tone="muted-foreground">Loading commit…</Type>
    </View>;
  }

  function DetailWide() {
    return <View testID="history-detail-wide" class="h-full min-h-0 flex-col border-l border-border">
      <If when={!detail() && !detailLoading()}><DetailEmpty /></If>
      <If when={detailLoading() && !detail()}><DetailLoadingState /></If>
      <If when={!!detail()}>
        <ResizablePanelGroup axis="vertical" class="h-full min-h-0"
          handleClass={resizeHandleClass}
          handleAccessibilityLabel="Resize commit details and patch">
          <ResizablePanel size={182} minSize={110}><Scroll class="h-full min-h-0" contentClass="flex-col"><CommitInfo compact={false} /></Scroll></ResizablePanel>
          <ResizablePanel size={160} minSize={80}><ChangedFiles /></ResizablePanel>
          <ResizablePanel minSize={140}><PatchPane /></ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>;
  }

  function DetailNarrow(narrowProps: { embedded?: boolean } = {}) {
    return <View testID="history-detail-narrow" class={`h-full min-h-0 flex-col ${narrowProps.embedded ? "" : "border-t border-border"}`}>
      <If when={!detail() && !detailLoading()}><DetailEmpty /></If>
      <If when={detailLoading() && !detail()}><DetailLoadingState /></If>
      <If when={!!detail()}>
        <ResizablePanelGroup axis="horizontal" class="h-full min-h-0"
          handleClass={resizeHandleClass}
          handleAccessibilityLabel="Resize commit details and patch">
          <ResizablePanel size={320} minSize={220} maxSize={460}>
            <View class="h-full min-h-0 flex-col border-r border-border">
              <CommitInfo compact />
              <ChangedFiles />
            </View>
          </ResizablePanel>
          <ResizablePanel minSize={240}><PatchPane topBorder={false} showOpenButton={!narrowProps.embedded} /></ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>;
  }

  return { DetailWide, DetailNarrow };
}
