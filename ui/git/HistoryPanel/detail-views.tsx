import { Clipboard, Scroll, Text, token, View } from "nsh";
import { Button, DiffView, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hint, IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";

import type { GitCommitFile } from "../git-types";
import { fileLineStats, fullDate, RefChip, statusColor } from "./common";
import type { HistoryState } from "./state";
import type { HistoryActions } from "./actions";

function LineDelta(props: { additions: number; deletions: number; binary?: boolean; testID?: string }) {
  return <View testID={props.testID} class="shrink-0 flex-row items-center gap-1">
    <If when={!!props.binary}>
      <Type role="caption" family="mono" tone="subtle-foreground">bin</Type>
    </If>
    <If when={!props.binary}>
      <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("group-green") }}>
        {`+${props.additions}`}
      </Text>
      <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("destructive") }}>
        {`-${props.deletions}`}
      </Text>
    </If>
  </View>;
}

export function createHistoryDetailViews(state: HistoryState, actions: HistoryActions) {
  const {
    props, detail, selectedFile, detailLoading, exporting,
    selectedRefs, selectedRefCount, selectedPatch, selectedFileInfo, selectedFileIndex,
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

  function FileRowView(rowProps: { file: () => GitCommitFile }) {
    const file = rowProps.file;
    const active = () => selectedFile() === file().path;
    const slug = () => slugifyId(file().path);
    const stats = () => {
      const current = detail();
      return current ? fileLineStats(file(), current.patch) : null;
    };
    return <View class="group w-full" onContextMenu={(event) => fileMenu(file(), event)}>
      <View
        testID={`history-file-${slug()}`}
        role="button"
        accessibilityLabel={file().path}
        accessibilityState={{ selected: active() }}
        onPress={(event) => {
          selectedFile.set(file().path);
          if (event.clickCount >= 2) openHistoryFile(file().path);
        }}
        class="h-6 w-full flex-row items-center gap-1.5 px-3 hover:bg-tab-selected active:bg-control-pressed">
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: statusColor(file().status),
        }}>{file().status}</Text>
        <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"} class="min-w-0 flex-1" lines={1}>
          {file().oldPath ? `${file().oldPath} → ${file().path}` : file().path}
        </Type>
        <If when={!!stats()}>
          <LineDelta testID={`history-file-stats-${slug()}`}
            additions={stats()!.additions} deletions={stats()!.deletions} binary={stats()!.binary} />
        </If>
        <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          style={{ opacity: active() ? 1 : undefined }}>
          <Button testID={`history-file-open-${slug()}`} accessibilityLabel="Open in Files"
            tooltip={<Hint>Open in Files</Hint>}
            onPress={() => openHistoryFile(file().path)}
            class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-1 ring-ring">
            <Icon name="files" size={12} color={token("icon")} />
          </Button>
        </View>
      </View>
    </View>;
  }

  function ChangedFiles() {
    return <If when={detail()}>{(item) =>
      <View class="h-full min-h-0 flex-col border-t border-border">
        <View class="h-(--height-status) shrink-0 flex-row items-center gap-2 px-3">
          <Type role="label" class="min-w-0 flex-1">Changed files</Type>
          <If when={!!commitStats()}>
            <LineDelta additions={commitStats()!.additions} deletions={commitStats()!.deletions} />
          </If>
          <Type role="mono">{`${item().files.length}`}</Type>
        </View>
        <If when={item().files.length > 0}>
          <Scroll class="min-h-0 flex-1" contentClass="flex-col py-1">
            <View class="relative flex-col">
              <Each of={item().files} key={(file) => file.path}>
                {(file) => <FileRowView file={file} />}
              </Each>
              <If when={selectedFileIndex() >= 0}>
                <View class="absolute left-0 right-0 bg-primary/20"
                  style={{
                    top: selectedFileIndex() * 24,
                    height: 24,
                    pointerEvents: "none",
                    zIndex: 1,
                  }} />
              </If>
            </View>
          </Scroll>
        </If>
        <If when={item().files.length === 0}>
          <View class="flex-1 items-center justify-center">
            <Type role="caption" tone="subtle-foreground">No changed paths reported.</Type>
          </View>
        </If>
      </View>
    }</If>;
  }

  function PatchPane() {
    return <If when={detail()}>{(item) =>
      <View class="h-full min-h-0 flex-col border-t border-border">
        <View class="h-(--height-status) shrink-0 flex-row items-center gap-1.5 border-b border-border px-3">
          <Icon name="file" size={12} color={token("icon")} />
          <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
            {selectedFile() ?? "Commit patch"}
          </Type>
          <If when={!!selectedFileStats()}>
            <LineDelta additions={selectedFileStats()!.additions} deletions={selectedFileStats()!.deletions} binary={selectedFileStats()!.binary} />
          </If>
          <If when={!!selectedFileInfo()}>
            <IconButton icon="files" label="Open in Files" testID="history-open-file"
              onPress={() => openHistoryFile(selectedFileInfo()!.path)} />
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

  function DetailNarrow() {
    return <View testID="history-detail-narrow" class="h-full min-h-0 flex-col border-t border-border">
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
          <ResizablePanel minSize={240}><PatchPane /></ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>;
  }

  return { DetailWide, DetailNarrow };
}
