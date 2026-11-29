import { computed, effect, signal, Text, token, untracked, View, type ContextMenuEvent, type JSX, type MouseEvent, type ViewRef } from "nsh";
import { DockArea, type DockAreaLayout, type DockTab } from "nsh/base";
import { Menu } from "nsh/desktop";
import { isRemoteHost, qualifyHostKey, splitHostKey } from "../../hosts";
import { Action, Hint, IconButton, splitHandleClass } from "../../shared/controls";
import { slugifyId } from "../../shared/format";
import { Icon, type IconName } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { EditorScrollOffset } from "../../state/session";
import { FilePreview, previewKind } from "../FilePreview";
import { isSearchablePreviewKind } from "../preview-find";
import type { PendingAnchorTracker } from "../preview-link-nav";
import type { MarkdownFileOpenRequest } from "../preview-links";
import type { BufferEntry, BufferStore } from "./buffer-store";
import { closeGroup, groupsOf, orderPinnedPanels, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topRightGroup } from "./dock-layout";
import { EditorFindBar, type EditorFindState, type PreviewFindTarget } from "./EditorFindBar";
import { MountedEditor } from "./MountedEditor";
import { isVirtualTab } from "./tabs";

export interface CustomTabInfo {
  title: string;
  detail?: string;
  tooltip?: string;
  icon?: IconName;
  filePath?: string;
  testID?: string;
}

export interface CustomTabAdapter {
  describe(id: string): CustomTabInfo | null;
  renderToolbar?(id: string): JSX.Element | null;
  renderPanel(id: string): JSX.Element | null;
  renderFileToolbarExtra?(path: string): JSX.Element | null;
}

export interface EditorDockProps {
  scopeKey?: () => string;
  initialLayout?: () => DockAreaLayout | undefined;
  onLayoutPersist?: (layout: DockAreaLayout) => void;
  openTabs: () => readonly string[];
  activePath: () => string | null;
  pinnedTabs?: () => readonly string[];
  onTogglePinTab?: (id: string) => void;
  buffers: BufferStore;
  find: EditorFindState;
  testPrefix: "files" | "standalone";
  editorTestID: string;
  emptyText: string;
  customTab?: CustomTabAdapter;
  leadingButton?: () => JSX.Element | null;
  trailingActions?: () => JSX.Element | null;
  onSelectTab: (id: string) => void;
  onOpenTab?: (path: string) => void;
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
  getPreviewScroll?: (path: string) => number;
  onPreviewScrollChange?: (path: string, y: number) => void;
  getEditorScroll?: (path: string) => EditorScrollOffset | undefined;
  onEditorScrollChange?: (path: string, offset: EditorScrollOffset) => void;
}

function canTogglePreview(path: string, entry: BufferEntry | undefined): boolean {
  if (!entry || entry.readOnly()) return false;
  const raw = splitHostKey(path).raw;
  return ["markdown", "html", "mermaid"].includes(previewKind(raw)) || raw.toLowerCase().endsWith(".svg");
}

function TabCloseMark(props: { dirty: boolean; pinned: boolean; active: boolean; slug: string }) {
  return <If when={props.dirty} else={
    <If when={props.pinned} else={<Icon name="close" size={11} color={token("muted-foreground")} />}>
      <View testID={`editor-tab-pinned-${props.slug}`} class="items-center justify-center">
        <Icon name="pin" size={11} color={token(props.active ? "primary" : "muted-foreground")} />
      </View>
    </If>
  }>
    <View testID={`editor-tab-dirty-${props.slug}`} class="h-2 w-2 rounded-full bg-notification-warning" />
  </If>;
}

/** Shared multi-tab + split-pane editor workspace built on NSH `DockArea`. */
export function EditorDock(props: EditorDockProps) {
  const emptyLayout = (): DockAreaLayout => ({ center: { type: "tabs", panels: [] } });
  const layout = signal<DockAreaLayout>(props.initialLayout?.() ?? emptyLayout());
  const localPinned = signal<readonly string[]>([]);
  let seenScope = props.scopeKey?.() ?? "";
  let near: string | null = null;

  const pinnedSet = computed(() => new Set(props.pinnedTabs ? props.pinnedTabs() : localPinned()));

  const commitLayout = (next: DockAreaLayout) => {
    layout.set(next);
    props.onLayoutPersist?.(next);
  };

  const fileLabels = computed(() => tabDisplayNames(props.openTabs().filter((id) => !isVirtualTab(id)), props.hostLabel));
  const multiGroup = computed(() => groupsOf(layout().center).filter((g) => g.panels.length > 0).length > 1);
  const topRight = computed(() => topRightGroup(layout().center));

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
      const next = syncLayout(base, keys, active, near, pinned);
      near = active;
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

  function openTabMenu(id: string, at?: { x: number; y: number }) {
    const group = groupsOf(layout().center).find((g) => g.panels.includes(id));
    const panels = group?.panels ?? props.openTabs();
    const pinned = pinnedSet();
    const isPinned = pinned.has(id);
    const index = panels.indexOf(id);
    const leftTabs = (index > 0 ? panels.slice(0, index) : []).filter((panel) => !pinned.has(panel));
    const rightTabs = (index >= 0 && index < panels.length - 1 ? panels.slice(index + 1) : []).filter((panel) => !pinned.has(panel));
    const otherTabs = panels.filter((panel) => panel !== id && !pinned.has(panel));
    const allTabs = panels.filter((panel) => !pinned.has(panel));
    const canSplit = panels.length >= 2;
    const virtual = isVirtualTab(id);
    const entry = virtual ? undefined : props.buffers.entry(id);
    void Menu.popup([
      { label: isPinned ? "Unpin tab" : "Pin tab", onSelect: () => togglePin(id) },
      { type: "separator" as const },
      { label: "Close tab", onSelect: () => props.onRequestCloseTab(id) },
      ...(props.onRequestCloseTabs ? [
        { label: "Close other tabs", disabled: otherTabs.length === 0, onSelect: () => props.onRequestCloseTabs!(otherTabs) },
        { label: "Close tabs to the left", disabled: leftTabs.length === 0, onSelect: () => props.onRequestCloseTabs!(leftTabs) },
        { label: "Close tabs to the right", disabled: rightTabs.length === 0, onSelect: () => props.onRequestCloseTabs!(rightTabs) },
        { label: "Close all tabs", disabled: allTabs.length === 0, onSelect: () => props.onRequestCloseTabs!(allTabs) },
      ] : props.onRequestCloseOthers && otherTabs.length > 0
        ? [{ label: "Close other tabs", onSelect: () => props.onRequestCloseOthers!(id) }]
        : []),
      { type: "separator" as const },
      { label: "Split right", disabled: !canSplit, onSelect: () => applySplit(id, "horizontal") },
      { label: "Split down", disabled: !canSplit, onSelect: () => applySplit(id, "vertical") },
      ...(multiGroup() ? [{ label: "Merge pane", onSelect: () => applyCloseGroup(id) }] : []),
      ...(!virtual ? [
        { type: "separator" as const },
        ...(props.onRevealInFiles ? [{ label: "Reveal in Files", onSelect: () => props.onRevealInFiles!(id) }] : []),
        ...(props.onRevealInFinder && (props.canRevealInFinder?.(id) ?? true)
          ? [{ label: "Reveal in Finder", onSelect: () => props.onRevealInFinder!(id) }]
          : []),
        ...(props.onOpenWithDefaultApp && (props.canOpenWithDefaultApp?.(id) ?? true)
          ? [{ label: "Open with default app", onSelect: () => props.onOpenWithDefaultApp!(id) }]
          : []),
        ...(props.onCopyPath ? [{ label: "Copy path", onSelect: () => props.onCopyPath!(id) }] : []),
        { label: "Reload from disk", disabled: !!entry?.dirty(), onSelect: () => props.buffers.reload(id) },
      ] : []),
    ], at);
  }

  function renderTab(tab: DockTab) {
    const id = tab.panel;
    const virtual = isVirtualTab(id);
    const slug = slugifyId(id);
    let node: ViewRef | undefined;
    effect(() => {
      if (props.activePath() === id) node?.reveal({ horizontal: "nearest", animated: false });
    });
    const info = computed<CustomTabInfo>(() => {
      if (virtual) return props.customTab?.describe(id) ?? { title: "Tab" };
      const { hostId, raw } = splitHostKey(id);
      const label = fileLabels().get(id) ?? { title: raw };
      const tooltip = isRemoteHost(hostId) ? `${props.hostLabel?.(hostId) ?? hostId}: ${raw}` : raw;
      return { title: label.title, detail: label.detail, tooltip, filePath: raw };
    });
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
      <View testID={isPinned() ? `editor-tab-unpin-${slug}` : `editor-tab-close-${slug}`} role="button"
        accessibilityLabel={isPinned() ? `Unpin ${info().title}` : `Close ${info().title}`}
        class="ml-0.5 h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
        onPress={() => {
          if (isPinned()) togglePin(id);
          else props.onRequestCloseTab(id);
        }}>
        <TabCloseMark dirty={isDirty()} pinned={isPinned()} active={isActive()} slug={slug} />
      </View>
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
        <IconButton icon="more" label="Tab actions"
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
    const canFind = () => !!entry() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly();

    return <View class="ml-auto shrink-0 flex-row items-center gap-1 px-2">
      {props.customTab?.renderFileToolbarExtra?.(id)}
      <If when={showPreview()}>
        <IconButton icon="eye" label={entry()?.previewMode() ? "Edit source" : "Preview"}
          testID={isActive() ? `${props.testPrefix}-preview-toggle` : `${props.testPrefix}-preview-toggle-${slug}`}
          tooltipPlacement="bottom" selected={!!entry()?.previewMode()}
          onPress={() => entry()?.previewMode.update((value) => !value)} />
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
      <IconButton icon="more" label="Tab actions"
        testID={isActive() ? "editor-tab-actions" : `editor-tab-actions-${slug}`}
        tooltipPlacement="bottom" onPress={() => openTabMenu(id)} />
      <If when={isTopRight() && !!props.trailingActions}>
        {props.trailingActions?.()}
      </If>
    </View>;
  }

  function renderPanel(panel: { id: string }) {
    const id = panel.id;
    if (isVirtualTab(id)) {
      return <View class="h-full min-h-0 flex-col bg-terminal-background"
        onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
        {props.customTab?.renderPanel(id)}
      </View>;
    }
    const { hostId: tabHostId, raw: rawPath } = splitHostKey(id);
    const slug = slugifyId(id);
    const entry = computed(() => props.buffers.entry(id));
    const isActive = () => props.activePath() === id;
    const allowOpenWith = () => !!props.onOpenWithDefaultApp && (props.canOpenWithDefaultApp?.(id) ?? true);
    const openExternal = () => props.onOpenWithDefaultApp?.(id);
    const paneWidth = signal(0);
    const previewFindTarget = signal<PreviewFindTarget | null>(null);
    const searchablePreview = () => isSearchablePreviewKind(previewKind(rawPath));
    effect(() => { entry()?.ensureLoaded(); });

    return <View class="relative h-full min-h-0 flex-col bg-terminal-background"
      onLayout={({ bounds }) => {
        if (paneWidth() !== bounds.size.width) paneWidth.set(bounds.size.width);
      }}
      onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
      <If when={!entry() || !entry()!.isLoaded() || entry()!.loading()}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Loading file…</Type>
        </View>
      </If>
      <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !!entry()!.fileNote()}>
        <View class="flex-1 items-center justify-center gap-2 px-6">
          <Type role="body" tone="muted-foreground" class="text-center">
            {!allowOpenWith() && entry()!.fileNote() === "This file is binary. Open it with the default app."
              ? "This binary file cannot be edited on a remote host."
              : entry()!.fileNote()}
          </Type>
          <If when={allowOpenWith()}>
            <Action testID={isActive() ? `${props.testPrefix}-open-with` : `${props.testPrefix}-open-with-${slug}`}
              onPress={openExternal}>Open with default app</Action>
          </If>
        </View>
      </If>
      <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && entry()!.previewMode()}>
        <FilePreview kind={previewKind(rawPath)}
          filePath={rawPath}
          active={isActive()}
          url={rawPath.toLowerCase().endsWith(".svg") && !entry()!.readOnly() && (entry()!.dirty() || !entry()!.previewUrl() || entry()!.diskVersion() > 1)
            ? `data:image/svg+xml,${encodeURIComponent(entry()!.text())}`
            : entry()!.previewUrl()}
          text={entry()!.text()}
          getScrollY={props.getPreviewScroll ? () => props.getPreviewScroll!(id) : undefined}
          onScrollChange={props.onPreviewScrollChange ? (y) => props.onPreviewScrollChange!(id, y) : undefined}
          resolvePreviewUrl={props.buffers.resolvePreviewUrl
            ? (target) => props.buffers.resolvePreviewUrl!(qualifyHostKey(tabHostId, target))
            : undefined}
          linkSchemes={props.linkSchemes?.()}
          pendingAnchor={props.pendingAnchors?.forPath(id) ?? null}
          onConsumePendingAnchor={props.pendingAnchors ? (nonce) => props.pendingAnchors!.consume(id, nonce) : undefined}
          onOpenTab={props.onOpenTab
            ? (target) => props.onOpenTab!(qualifyHostKey(tabHostId, target))
            : undefined}
          onOpenFileLink={props.onOpenMarkdownFileLink
            ? (request) => props.onOpenMarkdownFileLink!(request, tabHostId)
            : undefined}
          onOpenExternalUrl={props.onOpenExternalUrl}
          onLinkNotice={props.onLinkNotice}
          find={props.find}
          onRegisterFindTarget={(target) => previewFindTarget.set(target)}
          openWith={allowOpenWith() ? openExternal : undefined} />
      </If>
      <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode()}>
        <MountedEditor id={id} entry={entry()!}
          testID={isActive() ? props.editorTestID : `${props.editorTestID}-${slug}`}
          isActive={isActive} find={props.find}
          getScroll={props.getEditorScroll ? () => props.getEditorScroll!(id) : undefined}
          onScrollChange={props.onEditorScrollChange ? (offset) => props.onEditorScrollChange!(id, offset) : undefined}
          onSelect={() => props.onSelectTab(id)} />
      </If>
      <If when={isActive() && !!entry() && !entry()!.readOnly() && (!entry()!.previewMode() || searchablePreview())}>
        <EditorFindBar state={props.find}
          editor={() => entry()?.previewMode() ? null : (entry()?.editor() ?? null)}
          previewTarget={() => (entry()?.previewMode() && searchablePreview()) ? previewFindTarget() : null}
          readOnly={() => !!entry()?.readOnly()} paneWidth={paneWidth} />
      </If>
    </View>;
  }

  const leading = () => props.leadingButton?.() ?? null;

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
    <If when={props.openTabs().length > 0}>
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
        renderToolbar={renderToolbar}
        renderDragPreview={(tab) => {
          const virtual = isVirtualTab(tab.panel);
          const custom = virtual ? props.customTab?.describe(tab.panel) : null;
          const title = virtual
            ? custom?.title ?? "Tab"
            : fileLabels().get(tab.panel)?.title ?? tab.panel;
          const filePath = virtual ? custom?.filePath : splitHostKey(tab.panel).raw;
          return <View class="h-(--height-toolbar) flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-popover px-3 opacity-90">
            <If when={!!filePath}>
              <MaterialFileIcon path={filePath!} size={14} />
            </If>
            <If when={!filePath && !!custom?.icon}>
              <Icon name={custom!.icon!} size={13} color={token("icon")} />
            </If>
            <Type role="body">{title}</Type>
          </View>;
        }}
        groupClass="bg-terminal-background"
        tabBarClass="flex-row h-(--height-toolbar) items-center justify-between bg-editor-tab-bar border-b border-border"
        tabBarStyle={{ paddingLeft: leading() ? 36 : 0 }}
        tabClass="h-[35px] cursor-pointer border-r border-border/60 selected:bg-editor-tab-active hover:bg-tab-hover"
        contentClass="bg-terminal-background"
        dropIndicatorClass="bg-primary/15 border border-ring"
        handleClass={splitHandleClass}
        handleAccessibilityLabel="Resize editor panes" />
      <If when={!!leading()}>
        <View class="absolute left-0 top-0 h-(--height-toolbar) w-9 items-center justify-center border-b border-r border-border bg-editor-tab-bar">
          {leading()}
        </View>
      </If>
    </If>
  </View>;
}
