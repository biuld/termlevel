import { computed, effect, signal, Text, token, untracked, View, type ContextMenuEvent, type JSX, type MouseEvent, type ViewRef } from "nsh";
import { DockArea, type DockAreaLayout, type DockTab } from "nsh/base";
import { splitHostKey } from "../../hosts";
import { Hint, IconButton, splitHandleClass } from "../../shared/controls";
import { slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { EditorScrollOffset } from "../../state/session";
import { previewKind } from "../FilePreview";
import { isSearchablePreviewKind } from "../preview-find";
import type { PendingAnchorTracker } from "../preview-link-nav";
import type { MarkdownFileOpenRequest } from "../preview-links";
import type { EditorGitLensPaneAdapter } from "../git-lens";
import type { EditorNavigationPaneAdapter } from "../navigation";
import type { BufferEntry, BufferStore } from "./buffer-store";
import { closeGroup, groupsOf, orderPinnedPanels, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topLeftGroup, topRightGroup } from "./dock-layout";
import { openEditorTabMenu } from "./dock-menu";
import { canTogglePreview, describeDockTab, TabCloseButton, TabDragPreview, type CustomTabInfo } from "./dock-tab-helpers";
import { ReloadDirtyDialog } from "./EditorConflictBanner";
import type { EditorFindState } from "./EditorFindBar";
import { EditorPaneContent } from "./EditorPaneContent";
import type { EditorDisplayPrefs } from "./MountedEditor";
import { SidePreviewPane } from "./SidePreviewPane";
import { SplitClonePane } from "./SplitClonePane";
import { cloneTabId, isCloneTab, isPreviewTab, isVirtualTab, parseCloneTab, parsePreviewTab, previewTabId } from "./tabs";

export type { CustomTabInfo };

export interface CustomTabAdapter {
  describe(id: string): CustomTabInfo | null;
  renderToolbar?(id: string): JSX.Element | null;
  renderPanel(id: string): JSX.Element | null;
  renderFileToolbarExtra?(path: string): JSX.Element | null;
}

export interface EditorDockProps {
  scopeKey?: () => string;
  visible?: () => boolean;
  initialLayout?: () => DockAreaLayout | undefined;
  onLayoutPersist?: (layout: DockAreaLayout) => void;
  openTabs: () => readonly string[];
  activePath: () => string | null;
  pinnedTabs?: () => readonly string[];
  onTogglePinTab?: (id: string) => void;
  buffers: BufferStore;
  find: EditorFindState;
  editorPrefs?: EditorDisplayPrefs;
  gitLensFor?: (path: string, entry: BufferEntry) => EditorGitLensPaneAdapter | undefined;
  navigationFor?: (path: string, entry: BufferEntry) => EditorNavigationPaneAdapter | undefined;
  onRevealDirectory?: (dirPath: string) => void;
  onGoToLine?: () => void;
  testPrefix: "files" | "standalone";
  editorTestID: string;
  emptyText: string;
  customTab?: CustomTabAdapter;
  leadingButton?: () => JSX.Element | null;
  trailingActions?: () => JSX.Element | null;
  onSelectTab: (id: string) => void;
  onOpenTab?: (path: string) => void;
  onOpenSidePreview?: (path: string) => void;
  onOpenSplitClone?: (path: string) => void;
  onOpenMarkdownFileLink?: (request: MarkdownFileOpenRequest, hostId: string) => void | Promise<void>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLinkNotice?: (level: "info" | "error", title: string, body: string) => void;
  linkSchemes?: () => string;
  pendingAnchors?: PendingAnchorTracker;
  onReorderTabs?: (ids: string[]) => void;
  onRequestCloseTab: (id: string) => void;
  onRequestCloseTabs?: (ids: string[]) => void;
  onRequestCloseOthers?: (keepId: string) => void;
  onOpenWithDefaultApp?: (path: string) => void;
  canOpenWithDefaultApp?: (path: string) => boolean;
  onRevealInFiles?: (path: string) => void;
  onRevealInFinder?: (path: string) => void;
  canRevealInFinder?: (path: string) => boolean;
  hostLabel?: (hostId: string) => string | undefined;
  onCopyPath?: (path: string) => void;
  onCopyRelativePath?: (path: string) => void;
  getPreviewScroll?: (path: string) => number;
  onPreviewScrollChange?: (path: string, y: number) => void;
  getEditorScroll?: (path: string) => EditorScrollOffset | undefined;
  onEditorScrollChange?: (path: string, offset: EditorScrollOffset) => void;
}

/** Shared multi-tab + split-pane editor workspace built on NSH `DockArea`. */
export function EditorDock(props: EditorDockProps) {
  const emptyLayout = (): DockAreaLayout => ({ center: { type: "tabs", panels: [] } });
  const layout = signal<DockAreaLayout>(props.initialLayout?.() ?? emptyLayout());
  const localPinned = signal<readonly string[]>([]);
  const pendingReloadPath = signal<string | null>(null);
  let seenScope = props.scopeKey?.() ?? "";
  let near: string | null = null;
  let pendingSplit: { panel: string; axis: "horizontal" | "vertical" } | null = null;

  function requestReload(id: string) {
    const entry = props.buffers.entry(id);
    if (!entry) return;
    if (entry.dirty()) pendingReloadPath.set(id);
    else props.buffers.reload(id);
  }

  const pinnedSet = computed(() => new Set(props.pinnedTabs ? props.pinnedTabs() : localPinned()));

  const commitLayout = (next: DockAreaLayout) => {
    layout.set(next);
    props.onLayoutPersist?.(next);
  };

  const fileLabels = computed(() => tabDisplayNames(props.openTabs().filter((id) => !isVirtualTab(id)), props.hostLabel));
  const multiGroup = computed(() => groupsOf(layout().center).filter((g) => g.panels.length > 0).length > 1);
  const topLeft = computed(() => topLeftGroup(layout().center));
  const topRight = computed(() => topRightGroup(layout().center));
  const dockVisible = () => props.visible ? props.visible() : true;
  const displayedPanels = computed(() =>
    new Set(groupsOf(layout().center).map((g) => g.panels[g.activeIndex ?? 0]).filter((id): id is string => !!id)),
  );

  effect(() => {
    const scope = props.scopeKey?.() ?? "";
    const keys = props.openTabs();
    const active = props.activePath();
    const pinned = pinnedSet();
    untracked(() => {
      let base = layout();
      if (scope !== seenScope) {
        seenScope = scope;
        near = null;
        if (!props.pinnedTabs) localPinned.set([]);
        base = props.initialLayout?.() ?? emptyLayout();
      } else if (!props.pinnedTabs) {
        const keySet = new Set(keys);
        const kept = localPinned().filter((id) => keySet.has(id));
        if (kept.length !== localPinned().length) localPinned.set(kept);
      }
      let next = syncLayout(base, keys, active, near, pinned);
      if (pendingSplit && keys.includes(pendingSplit.panel)) {
        const splitReq = pendingSplit;
        pendingSplit = null;
        const split = splitPane(next, splitReq.panel, splitReq.axis);
        if (split) next = split;
      }
      if (active == null || panelsOf(next).includes(active)) near = active;
      if (!sameLayout(next, layout())) commitLayout(next);
    });
  });

  function togglePin(id: string) {
    const nextPinned = new Set(pinnedSet());
    if (nextPinned.has(id)) nextPinned.delete(id);
    else nextPinned.add(id);
    if (props.onTogglePinTab) {
      props.onTogglePinTab(id);
    } else {
      localPinned.set([...nextPinned]);
    }
    const next = orderPinnedPanels(layout(), nextPinned);
    if (!sameLayout(next, layout())) {
      commitLayout(next);
      props.onReorderTabs?.(panelsOf(next));
    }
  }

  function applySplit(panel: string, axis: "horizontal" | "vertical") {
    const next = splitPane(layout(), panel, axis);
    if (!next) return;
    commitLayout(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function applyCloseGroup(panel: string) {
    const next = closeGroup(layout(), panel, pinnedSet());
    if (!next) return;
    commitLayout(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function openSidePreview(path: string) {
    if (!props.onOpenSidePreview) return;
    const entry = props.buffers.entry(path);
    if (entry?.previewMode()) entry.previewMode.set(false);
    const previewId = previewTabId(path);
    if (!props.openTabs().includes(previewId)) {
      pendingSplit = { panel: previewId, axis: "horizontal" };
    } else {
      const split = splitPane(layout(), previewId, "horizontal");
      if (split) commitLayout(split);
    }
    props.onOpenSidePreview(path);
  }

  function openSplitClone(path: string, axis: "horizontal" | "vertical") {
    if (!props.onOpenSplitClone) return;
    const cloneId = cloneTabId(path);
    if (!props.openTabs().includes(cloneId)) {
      pendingSplit = { panel: cloneId, axis };
    } else {
      const split = splitPane(layout(), cloneId, axis);
      if (split) commitLayout(split);
    }
    props.onOpenSplitClone(path);
  }

  function openTabMenu(id: string, at?: { x: number; y: number }) {
    openEditorTabMenu({
      id, at, layout: layout(), openTabs: props.openTabs(), pinned: pinnedSet(),
      multiGroup: multiGroup(), buffers: props.buffers,
      onTogglePin: togglePin, onRequestCloseTab: props.onRequestCloseTab,
      onRequestCloseTabs: props.onRequestCloseTabs, onRequestCloseOthers: props.onRequestCloseOthers,
      onSplit: applySplit,
      onSplitClone: props.onOpenSplitClone ? openSplitClone : undefined,
      onOpenSidePreview: props.onOpenSidePreview ? openSidePreview : undefined,
      canSidePreview: !isVirtualTab(id) && canTogglePreview(id, props.buffers.entry(id)),
      onMergeGroup: applyCloseGroup,
      onRevealInFiles: props.onRevealInFiles, onRevealInFinder: props.onRevealInFinder,
      canRevealInFinder: props.canRevealInFinder, onOpenWithDefaultApp: props.onOpenWithDefaultApp,
      canOpenWithDefaultApp: props.canOpenWithDefaultApp, onCopyPath: props.onCopyPath,
      onCopyRelativePath: props.onCopyRelativePath,
      onRequestReload: requestReload,
    });
  }

  function renderTab(tab: DockTab) {
    const id = tab.panel;
    const virtual = isVirtualTab(id);
    const slug = slugifyId(id);
    let node: ViewRef | undefined;
    effect(() => {
      if (props.activePath() === id) node?.reveal({ horizontal: "nearest", animated: false });
    });
    const info = computed<CustomTabInfo>(() =>
      describeDockTab(id, fileLabels(), props.hostLabel, props.customTab ? (tabId) => props.customTab!.describe(tabId) : undefined),
    );
    const isActive = computed(() => props.activePath() === id);
    const isPinned = computed(() => pinnedSet().has(id));
    const entry = computed(() => virtual ? undefined : props.buffers.entry(id));
    const isDirty = computed(() => !!entry()?.dirty());

    return <View ref={(ref) => { node = ref; }}
      testID={info().testID ?? `editor-tab-${slug}`}
      accessibilityLabel={info().tooltip ?? info().title}
      tooltip={<Hint placement="bottom">{info().tooltip ?? info().title}</Hint>}
      class="group h-[35px] flex-row items-center gap-1.5 pl-3 pr-1.5"
      onPress={() => props.onSelectTab(id)}
      onMouseUp={(event: MouseEvent) => {
        if (event.button === "middle" && !isPinned()) props.onRequestCloseTab(id);
      }}
      onContextMenu={(event: ContextMenuEvent) => openTabMenu(id, event.pagePosition)}>
      <If when={!!info().filePath}>
        <MaterialFileIcon path={info().filePath!} size={14} />
      </If>
      <If when={!info().filePath && !!info().icon}>
        <Icon name={info().icon!} size={13} color={token(isActive() ? "icon-active" : "icon")} />
      </If>
      <Text class="text-(length:--text-body)"
        style={{
          color: token(isActive() ? "foreground" : "muted-foreground"),
          fontWeight: isActive() ? "500" : "400",
          numberOfLines: 1,
        }}>{info().title}</Text>
      <If when={!!info().detail}>
        <Text class="text-(length:--text-caption) text-subtle-foreground" style={{ numberOfLines: 1 }}>
          {info().detail}
        </Text>
      </If>
      <TabCloseButton dirty={isDirty()} pinned={isPinned()} active={isActive()} slug={slug}
        title={info().title}
        onPress={() => {
          if (isPinned()) togglePin(id);
          else props.onRequestCloseTab(id);
        }} />
    </View>;
  }

  function renderToolbar(tab: DockTab) {
    const id = tab.panel;
    const virtual = isVirtualTab(id);
    const slug = slugifyId(id);
    const isActive = () => props.activePath() === id;
    const isTopRight = () => !!topRight()?.panels.includes(id);

    if (virtual) {
      return <View class="ml-auto shrink-0 flex-row items-center gap-1 px-2">
        {props.customTab?.renderToolbar?.(id)}
        <IconButton icon="more" label="Tab actions" hasPopup
          testID={isActive() ? "editor-tab-actions" : `editor-tab-actions-${slug}`}
          onPress={() => openTabMenu(id)} />
        <If when={isTopRight() && !!props.trailingActions}>
          {props.trailingActions?.()}
        </If>
      </View>;
    }

    const entry = computed(() => props.buffers.entry(id));
    const showPreview = () => canTogglePreview(id, entry());
    const showSave = () => !!entry() && !entry()!.readOnly() && entry()!.dirty();
    const canFind = () => !!entry() && !entry()!.loading() && (
      (!entry()!.fileNote() && !entry()!.readOnly())
      || (entry()!.isOversized() && props.buffers.hasReadRange())
    );

    return <View class="ml-auto shrink-0 flex-row items-center gap-1 px-2">
      {props.customTab?.renderFileToolbarExtra?.(id)}
      <If when={showPreview()}>
        <IconButton icon="eye" label={entry()?.previewMode() ? "Edit source" : "Preview"}
          testID={isActive() ? `${props.testPrefix}-preview-toggle` : `${props.testPrefix}-preview-toggle-${slug}`}
          tooltipPlacement="bottom" selected={!!entry()?.previewMode()}
          onPress={() => entry()?.previewMode.update((value) => !value)} />
        <If when={!!props.onOpenSidePreview}>
          <IconButton icon="splitRight" label="Open preview to the side"
            testID={isActive() ? `${props.testPrefix}-split-preview` : `${props.testPrefix}-split-preview-${slug}`}
            tooltipPlacement="bottom"
            onPress={() => openSidePreview(id)} />
        </If>
      </If>
      <If when={showSave()}>
        <IconButton icon="save" label="Save file"
          testID={isActive() ? `${props.testPrefix}-save` : `${props.testPrefix}-save-${slug}`}
          tooltipPlacement="bottom" disabled={!!entry()?.saving()}
          onPress={() => { void props.buffers.save(id); }} />
      </If>
      <If when={canFind() && isActive()}>
        <IconButton icon="search" label={props.find.open() ? "Close find" : "Find in file"}
          testID={`${props.testPrefix}-find`} tooltipPlacement="bottom" selected={props.find.open()}
          onPress={() => {
            if (props.find.open()) {
              props.find.close();
            } else {
              const raw = splitHostKey(id).raw;
              if (entry()?.previewMode() && !isSearchablePreviewKind(previewKind(raw))) {
                entry()?.previewMode.set(false);
              }
              props.find.openWith();
            }
          }} />
      </If>
      <IconButton icon="more" label="Tab actions" hasPopup
        testID={isActive() ? "editor-tab-actions" : `editor-tab-actions-${slug}`}
        tooltipPlacement="bottom" onPress={() => openTabMenu(id)} />
      <If when={isTopRight() && !!props.trailingActions}>
        {props.trailingActions?.()}
      </If>
    </View>;
  }

  function renderPanel(panel: { id: string }) {
    const id = panel.id;
    const panelVisible = () => dockVisible() && displayedPanels().has(id);
    if (isPreviewTab(id)) {
      const sourcePath = parsePreviewTab(id) ?? "";
      return <View class="h-full min-h-0 flex-col bg-terminal-background"
        onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
        <If when={panelVisible() && !!sourcePath}>
          <SidePreviewPane sourcePath={sourcePath} tabId={id}
            active={() => props.activePath() === id} visible={panelVisible}
            buffers={props.buffers} linkSchemes={props.linkSchemes}
            pendingAnchors={props.pendingAnchors} onOpenTab={props.onOpenTab}
            onOpenMarkdownFileLink={props.onOpenMarkdownFileLink}
            onOpenExternalUrl={props.onOpenExternalUrl} onLinkNotice={props.onLinkNotice}
            onOpenWithDefaultApp={props.onOpenWithDefaultApp}
            canOpenWithDefaultApp={props.canOpenWithDefaultApp}
            getPreviewScroll={props.getPreviewScroll}
            onPreviewScrollChange={props.onPreviewScrollChange} />
        </If>
      </View>;
    }
    if (isCloneTab(id)) {
      const sourcePath = parseCloneTab(id) ?? "";
      return <View class="h-full min-h-0 flex-col bg-terminal-background"
        onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
        <If when={panelVisible() && !!sourcePath}>
          <SplitClonePane sourcePath={sourcePath} visible={panelVisible}
            buffers={props.buffers} editorPrefs={props.editorPrefs} />
        </If>
      </View>;
    }
    if (isVirtualTab(id)) {
      return <View class="h-full min-h-0 flex-col bg-terminal-background"
        onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
        <If when={panelVisible()}>
          {() => props.customTab?.renderPanel(id) ?? null}
        </If>
      </View>;
    }
    return <EditorPaneContent id={id}
      buffers={props.buffers} find={props.find} activePath={props.activePath} visible={panelVisible}
      testPrefix={props.testPrefix} editorTestID={props.editorTestID}
      editorPrefs={props.editorPrefs} gitLensFor={props.gitLensFor}
      navigationFor={props.navigationFor}
      onRevealInFiles={props.onRevealInFiles}
      onRevealDirectory={props.onRevealDirectory}
      onGoToLine={props.onGoToLine}
      onSelectTab={props.onSelectTab} onOpenTab={props.onOpenTab}
      onOpenMarkdownFileLink={props.onOpenMarkdownFileLink}
      onOpenExternalUrl={props.onOpenExternalUrl}
      onLinkNotice={props.onLinkNotice}
      linkSchemes={props.linkSchemes}
      pendingAnchors={props.pendingAnchors}
      onOpenWithDefaultApp={props.onOpenWithDefaultApp}
      canOpenWithDefaultApp={props.canOpenWithDefaultApp}
      getPreviewScroll={props.getPreviewScroll}
      onPreviewScrollChange={props.onPreviewScrollChange}
      getEditorScroll={props.getEditorScroll}
      onEditorScrollChange={props.onEditorScrollChange} />;
  }

  const leading = () => props.leadingButton?.() ?? null;

  function renderTabBarPrefix(tab: DockTab) {
    const id = tab.panel;
    const isTopLeft = () => !!topLeft()?.panels.includes(id);
    return <View class="shrink-0 flex-row items-center">
      {() => {
        if (!isTopLeft()) return null;
        const button = leading();
        if (!button) return null;
        return <View testID="editor-tab-bar-prefix" class="h-[35px] w-9 shrink-0 items-center justify-center border-r border-border bg-editor-tab-bar">
          {button}
        </View>;
      }}
    </View>;
  }

  return <View class="relative min-h-0 min-w-0 flex-1 flex-col">
    <If when={props.openTabs().length === 0}>
      <View class="h-(--height-toolbar) shrink-0 flex-row items-center border-b border-border bg-editor-tab-bar px-2">
        {leading()}
        <View class="flex-1" />
        {props.trailingActions?.()}
      </View>
      <View class="flex-1 items-center justify-center bg-terminal-background">
        <Type role="body" tone="muted-foreground">{props.emptyText}</Type>
      </View>
    </If>
    <If when={props.openTabs().length > 0 && (dockVisible() || props.buffers.hasDirty())}>
      <DockArea testID="editor-dock" class="min-h-0 flex-1 bg-terminal-background"
        compact={false}
        layout={layout()}
        onLayoutChange={({ layout: rawNext }) => {
          const next = orderPinnedPanels(rawNext, pinnedSet());
          commitLayout(next);
          const nextPanels = panelsOf(next);
          if (!sameStringList(nextPanels, props.openTabs())) {
            props.onReorderTabs?.(nextPanels);
          }
          const currentActive = props.activePath();
          const displayed = new Set(groupsOf(next.center).map((g) => g.panels[g.activeIndex ?? 0]));
          if (!currentActive || !displayed.has(currentActive)) {
            const group = currentActive ? groupsOf(next.center).find((g) => g.panels.includes(currentActive)) : groupsOf(next.center)[0];
            const picked = group?.panels[group.activeIndex ?? 0] ?? nextPanels[0];
            if (picked) props.onSelectTab(picked);
          }
        }}
        panels={props.openTabs().map((id) => ({ id, closable: false, zoomable: false }))}
        renderPanel={renderPanel}
        renderTab={renderTab}
        renderTabBarPrefix={renderTabBarPrefix}
        renderToolbar={renderToolbar}
        renderDragPreview={(tab) => (
          <TabDragPreview info={describeDockTab(tab.panel, fileLabels(), props.hostLabel, props.customTab ? (tabId) => props.customTab!.describe(tabId) : undefined)} />
        )}
        groupClass="bg-terminal-background"
        tabBarClass="flex-row h-(--height-toolbar) items-center justify-between bg-editor-tab-bar border-b border-border"
        tabClass="h-[35px] cursor-pointer border-r border-border/60 selected:bg-editor-tab-active hover:bg-tab-hover"
        contentClass="bg-terminal-background"
        dropIndicatorClass="bg-primary/15 border border-ring"
        handleClass={splitHandleClass}
        handleAccessibilityLabel="Resize editor panes" />
    </If>
    <ReloadDirtyDialog
      path={pendingReloadPath()}
      onCancel={() => pendingReloadPath.set(null)}
      onConfirm={() => {
        const target = pendingReloadPath();
        pendingReloadPath.set(null);
        if (target) props.buffers.reload(target, { force: true });
      }} />
  </View>;
}
