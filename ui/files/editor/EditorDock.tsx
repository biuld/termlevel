import { cleanup, computed, effect, signal, Text, token, untracked, View, type ContextMenuEvent, type JSX, type MouseEvent, type ViewRef } from "nsh";
import { DockArea, Editor, type DockAreaLayout, type DockTab, type EditorRef } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Action, Hint, IconButton, splitHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { slugifyId } from "../../shared/format";
import { Icon, type IconName } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { FilePreview, previewKind } from "../FilePreview";
import type { BufferEntry, BufferStore } from "./buffer-store";
import { closeGroup, groupsOf, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topRightGroup } from "./dock-layout";
import { EditorFindBar, type EditorFindState } from "./EditorFindBar";
import { isVirtualTab } from "./tabs";

export interface CustomTabInfo {
  title: string;
  detail?: string;
  tooltip?: string;
  icon?: IconName;
  filePath?: string;
  preview?: boolean;
  testID?: string;
}

export interface CustomTabAdapter {
  describe(id: string): CustomTabInfo | null;
  renderToolbar?(id: string): JSX.Element | null;
  renderPanel(id: string): JSX.Element | null;
  onPinTab?(id: string): void;
  renderFileToolbarExtra?(path: string): JSX.Element | null;
}

export interface EditorDockProps {
  scopeKey?: () => string;
  initialLayout?: () => DockAreaLayout | undefined;
  onLayoutPersist?: (layout: DockAreaLayout) => void;
  openTabs: () => readonly string[];
  activePath: () => string | null;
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
  onReorderTabs?: (ids: string[]) => void;
  onRequestCloseTab: (id: string) => void;
  onRequestCloseOthers?: (keepId: string) => void;
  onOpenWithDefaultApp?: (path: string) => void;
  onRevealInFiles?: (path: string) => void;
  onRevealInFinder?: (path: string) => void;
  onCopyPath?: (path: string) => void;
}

function canTogglePreview(path: string, entry: BufferEntry | undefined): boolean {
  if (!entry || entry.readOnly()) return false;
  return ["markdown", "html", "mermaid"].includes(previewKind(path)) || path.toLowerCase().endsWith(".svg");
}

function TabCloseMark(props: { dirty: boolean; slug: string }) {
  return <If when={props.dirty} else={<Icon name="close" size={11} color={token("muted-foreground")} />}>
    <View testID={`editor-tab-dirty-${props.slug}`} class="h-2 w-2 rounded-full bg-notification-warning" />
  </If>;
}

/**
 * Wraps the native `Editor` so its `EditorRef` is cleared immediately on
 * unmount (e.g. toggling Preview mode or loading), preventing stale refs in
 * `EditorFindBar` and jump-to-line reveal effects.
 */
function MountedEditor(props: {
  id: string;
  entry: BufferEntry;
  testID: string;
  isActive: () => boolean;
  find: EditorFindState;
  onSelect: () => void;
}) {
  const target = props.entry;
  let mounted: EditorRef | null = null;
  cleanup(() => {
    if (mounted && untracked(target.editor) === mounted) {
      target.editor.set(null);
    }
    mounted = null;
  });

  return <Editor testID={props.testID}
    class="min-h-0 flex-1" defaultValue={untracked(target.text)} language={props.id}
    ref={(ref) => {
      mounted = ref;
      target.editor.set(ref);
    }}
    readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
    lineHeight={token("leading-body") + 4} decorations={target.lineMarks()} gutterDecorationsWidth={4}
    search={props.isActive() ? props.find.search() : null}
    onFocus={() => { if (!props.isActive()) props.onSelect(); }}
    onChange={({ value }) => target.syncFromEditor(value)}
    onSelectionChange={({ selections }) => {
      const primary = selections[selections.length - 1];
      if (primary) target.cursor.set({ line: primary.head.line + 1, column: primary.head.column + 1 });
    }}
    onSearchChange={({ result }) => { if (props.isActive()) props.find.result.set(result); }}
    onFindWithSelection={({ query }) => {
      props.onSelect();
      props.find.openWith(query);
    }} />;
}

/** Shared multi-tab + split-pane editor workspace built on NSH `DockArea`. */
export function EditorDock(props: EditorDockProps) {
  const emptyLayout = (): DockAreaLayout => ({ center: { type: "tabs", panels: [] } });
  const layout = signal<DockAreaLayout>(props.initialLayout?.() ?? emptyLayout());
  let seenScope = props.scopeKey?.() ?? "";
  let near: string | null = null;

  const commitLayout = (next: DockAreaLayout) => {
    layout.set(next);
    props.onLayoutPersist?.(next);
  };

  const fileLabels = computed(() => tabDisplayNames(props.openTabs().filter((id) => !isVirtualTab(id))));
  const multiGroup = computed(() => groupsOf(layout().center).filter((g) => g.panels.length > 0).length > 1);
  const topRight = computed(() => topRightGroup(layout().center));

  effect(() => {
    const scope = props.scopeKey?.() ?? "";
    const keys = props.openTabs();
    const active = props.activePath();
    untracked(() => {
      let base = layout();
      if (scope !== seenScope) {
        seenScope = scope;
        near = null;
        base = props.initialLayout?.() ?? emptyLayout();
      }
      const next = syncLayout(base, keys, active, near);
      near = active;
      if (!sameLayout(next, layout())) commitLayout(next);
    });
  });

  function applySplit(panel: string, axis: "horizontal" | "vertical") {
    const next = splitPane(layout(), panel, axis);
    if (!next) return;
    commitLayout(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function applyCloseGroup(panel: string) {
    const next = closeGroup(layout(), panel);
    if (!next) return;
    commitLayout(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function openTabMenu(id: string, at?: { x: number; y: number }) {
    const group = groupsOf(layout().center).find((g) => g.panels.includes(id));
    const canSplit = (group?.panels.length ?? 0) >= 2;
    const virtual = isVirtualTab(id);
    const customInfo = virtual ? props.customTab?.describe(id) : null;
    const entry = virtual ? undefined : props.buffers.entry(id);
    void Menu.popup([
      ...(customInfo?.preview && props.customTab?.onPinTab
        ? [{ label: "Pin tab", onSelect: () => props.customTab!.onPinTab!(id) }]
        : []),
      { label: "Close tab", onSelect: () => props.onRequestCloseTab(id) },
      ...(props.onRequestCloseOthers && props.openTabs().length > 1
        ? [{ label: "Close other tabs", onSelect: () => props.onRequestCloseOthers!(id) }]
        : []),
      { type: "separator" as const },
      { label: "Split right", disabled: !canSplit, onSelect: () => applySplit(id, "horizontal") },
      { label: "Split down", disabled: !canSplit, onSelect: () => applySplit(id, "vertical") },
      ...(multiGroup() ? [{ label: "Merge pane", onSelect: () => applyCloseGroup(id) }] : []),
      ...(!virtual ? [
        { type: "separator" as const },
        ...(props.onRevealInFiles ? [{ label: "Reveal in Files", onSelect: () => props.onRevealInFiles!(id) }] : []),
        ...(props.onRevealInFinder ? [{ label: "Reveal in Finder", onSelect: () => props.onRevealInFinder!(id) }] : []),
        ...(props.onOpenWithDefaultApp ? [{ label: "Open with default app", onSelect: () => props.onOpenWithDefaultApp!(id) }] : []),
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
      const label = fileLabels().get(id) ?? { title: id };
      return { title: label.title, detail: label.detail, tooltip: id, filePath: id };
    });
    const isActive = computed(() => props.activePath() === id);
    const entry = computed(() => virtual ? undefined : props.buffers.entry(id));
    const isDirty = computed(() => !!entry()?.dirty());

    return <View ref={(ref) => { node = ref; }}
      testID={info().testID ?? `editor-tab-${slug}`}
      accessibilityLabel={info().tooltip ?? info().title}
      tooltip={<Hint placement="bottom">{info().tooltip ?? info().title}</Hint>}
      class="group h-[35px] flex-row items-center gap-1.5 pl-3 pr-1.5"
      onPress={(event) => {
        props.onSelectTab(id);
        if (event.clickCount >= 2 && info().preview) props.customTab?.onPinTab?.(id);
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button === "middle") props.onRequestCloseTab(id);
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
          fontStyle: info().preview ? "italic" : "normal",
          numberOfLines: 1,
        }}>{info().title}</Text>
      <If when={!!info().detail}>
        <Text class="text-(length:--text-caption) text-subtle-foreground" style={{ numberOfLines: 1 }}>
          {info().detail}
        </Text>
      </If>
      <View testID={`editor-tab-close-${slug}`} role="button" accessibilityLabel={`Close ${info().title}`}
        class="ml-0.5 h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
        onPress={() => props.onRequestCloseTab(id)}>
        <TabCloseMark dirty={isDirty()} slug={slug} />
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
              if (entry()?.previewMode()) entry()?.previewMode.set(false);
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
    const slug = slugifyId(id);
    const entry = computed(() => props.buffers.entry(id));
    const isActive = () => props.activePath() === id;
    const openExternal = () => props.onOpenWithDefaultApp?.(id);
    const paneWidth = signal(0);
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
            {!props.onOpenWithDefaultApp && entry()!.fileNote() === "This file is binary. Open it with the default app."
              ? "This binary file cannot be edited on a remote host."
              : entry()!.fileNote()}
          </Type>
          <If when={!!props.onOpenWithDefaultApp}>
            <Action testID={isActive() ? `${props.testPrefix}-open-with` : `${props.testPrefix}-open-with-${slug}`}
              onPress={openExternal}>Open with default app</Action>
          </If>
        </View>
      </If>
      <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && entry()!.previewMode()}>
        <FilePreview kind={previewKind(id)}
          filePath={id}
          active={isActive()}
          url={id.toLowerCase().endsWith(".svg") && !entry()!.readOnly() && (entry()!.dirty() || !entry()!.previewUrl() || entry()!.diskVersion() > 1)
            ? `data:image/svg+xml,${encodeURIComponent(entry()!.text())}`
            : entry()!.previewUrl()}
          text={entry()!.text()}
          resolvePreviewUrl={props.buffers.resolvePreviewUrl}
          onOpenTab={props.onOpenTab}
          openWith={props.onOpenWithDefaultApp ? openExternal : undefined} />
      </If>
      <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode()}>
        <MountedEditor id={id} entry={entry()!}
          testID={isActive() ? props.editorTestID : `${props.editorTestID}-${slug}`}
          isActive={isActive} find={props.find}
          onSelect={() => props.onSelectTab(id)} />
      </If>
      <If when={isActive() && !!entry() && !entry()!.readOnly() && !entry()!.previewMode()}>
        <EditorFindBar state={props.find} editor={() => entry()?.editor() ?? null}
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
        onLayoutChange={({ layout: next }) => {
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
          const filePath = virtual ? custom?.filePath : tab.panel;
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
