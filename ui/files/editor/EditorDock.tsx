import { computed, effect, signal, Text, token, untracked, View, type ContextMenuEvent, type JSX, type MouseEvent, type ViewRef } from "nsh";
import { DockArea, Editor, type DockAreaLayout, type DockTab } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Action, Hint, IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { FilePreview, previewKind } from "../FilePreview";
import type { BufferEntry, BufferStore } from "./buffer-store";
import { closeGroup, groupsOf, panelsOf, sameLayout, splitPane, syncLayout, tabDisplayNames, topRightGroup } from "./dock-layout";
import type { EditorFindState } from "./EditorFindBar";

export interface EditorDockProps {
  openTabs: () => readonly string[];
  activePath: () => string | null;
  buffers: BufferStore;
  find: EditorFindState;
  testPrefix: "files" | "standalone";
  editorTestID: string;
  emptyText: string;
  /** Optional left-side corner button (e.g. expand collapsed file tree). */
  leadingButton?: () => JSX.Element | null;
  /** Optional extra buttons at the top-right tab bar (e.g. open file / close editor). */
  trailingActions?: () => JSX.Element | null;
  onSelectTab: (path: string) => void;
  onReorderTabs?: (paths: string[]) => void;
  onRequestCloseTab: (path: string) => void;
  onRequestCloseOthers?: (keepPath: string) => void;
  onOpenWithDefaultApp?: (path: string) => void;
  onRevealInFinder?: (path: string) => void;
  onCopyPath?: (path: string) => void;
}

function canTogglePreview(path: string, entry: BufferEntry | undefined): boolean {
  if (!entry || entry.readOnly()) return false;
  return ["markdown", "html"].includes(previewKind(path)) || path.toLowerCase().endsWith(".svg");
}

function TabCloseMark(props: { dirty: boolean; slug: string }) {
  return <If when={props.dirty} else={<Icon name="close" size={11} color={token("muted-foreground")} />}>
    <View testID={`editor-tab-dirty-${props.slug}`} class="h-2 w-2 rounded-full bg-notification-warning" />
  </If>;
}

/** Shared multi-tab + split-pane editor workspace built on NSH `DockArea`. */
export function EditorDock(props: EditorDockProps) {
  const layout = signal<DockAreaLayout>({ center: { type: "tabs", panels: [] } });
  let near: string | null = null;

  const labels = computed(() => tabDisplayNames(props.openTabs()));
  const multiGroup = computed(() => groupsOf(layout().center).filter((g) => g.panels.length > 0).length > 1);
  const topRight = computed(() => topRightGroup(layout().center));

  effect(() => {
    const keys = props.openTabs();
    const active = props.activePath();
    untracked(() => {
      const next = syncLayout(layout(), keys, active, near);
      near = active;
      if (!sameLayout(next, layout())) layout.set(next);
    });
  });

  function applySplit(panel: string, axis: "horizontal" | "vertical") {
    const next = splitPane(layout(), panel, axis);
    if (!next) return;
    layout.set(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function applyCloseGroup(panel: string) {
    const next = closeGroup(layout(), panel);
    if (!next) return;
    layout.set(next);
    props.onSelectTab(panel);
    props.onReorderTabs?.(panelsOf(next));
  }

  function openTabMenu(path: string, at?: { x: number; y: number }) {
    const group = groupsOf(layout().center).find((g) => g.panels.includes(path));
    const canSplit = (group?.panels.length ?? 0) >= 2;
    const entry = props.buffers.entry(path);
    void Menu.popup([
      { label: "Close tab", onSelect: () => props.onRequestCloseTab(path) },
      ...(props.onRequestCloseOthers && props.openTabs().length > 1
        ? [{ label: "Close other tabs", onSelect: () => props.onRequestCloseOthers!(path) }]
        : []),
      { type: "separator" as const },
      { label: "Split right", disabled: !canSplit, onSelect: () => applySplit(path, "horizontal") },
      { label: "Split down", disabled: !canSplit, onSelect: () => applySplit(path, "vertical") },
      ...(multiGroup() ? [{ label: "Merge pane", onSelect: () => applyCloseGroup(path) }] : []),
      { type: "separator" as const },
      ...(props.onRevealInFinder ? [{ label: "Reveal in Finder", onSelect: () => props.onRevealInFinder!(path) }] : []),
      ...(props.onOpenWithDefaultApp ? [{ label: "Open with default app", onSelect: () => props.onOpenWithDefaultApp!(path) }] : []),
      ...(props.onCopyPath ? [{ label: "Copy path", onSelect: () => props.onCopyPath!(path) }] : []),
      { label: "Reload from disk", disabled: !!entry?.dirty(), onSelect: () => props.buffers.reload(path) },
    ], at);
  }

  function renderTab(tab: DockTab) {
    const path = tab.panel;
    const slug = slugifyId(path);
    let node: ViewRef | undefined;
    effect(() => {
      if (props.activePath() === path) node?.reveal({ horizontal: "nearest", animated: false });
    });
    const info = () => labels().get(path) ?? { title: path };
    const isActive = () => props.activePath() === path;
    const isDirty = () => props.buffers.isDirty(path);

    return <View ref={(ref) => { node = ref; }}
      testID={`editor-tab-${slug}`}
      accessibilityLabel={path}
      tooltip={<Hint>{path}</Hint>}
      class="group h-(--height-toolbar) flex-row items-center gap-1.5 pl-3 pr-1.5"
      onPress={() => props.onSelectTab(path)}
      onMouseUp={(event: MouseEvent) => {
        if (event.button === "middle") props.onRequestCloseTab(path);
      }}
      onContextMenu={(event: ContextMenuEvent) => openTabMenu(path, event.pagePosition)}>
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
      <View testID={`editor-tab-close-${slug}`} role="button" accessibilityLabel={`Close ${info().title}`}
        class="ml-0.5 h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
        onPress={() => props.onRequestCloseTab(path)}>
        <TabCloseMark dirty={isDirty()} slug={slug} />
      </View>
    </View>;
  }

  function renderToolbar(tab: DockTab) {
    const path = tab.panel;
    const slug = slugifyId(path);
    const isActive = () => props.activePath() === path;
    const isTopRight = () => !!topRight()?.panels.includes(path);
    const entry = () => props.buffers.entry(path);
    const showPreview = () => canTogglePreview(path, entry());
    const showSave = () => !!entry() && !entry()!.readOnly() && entry()!.dirty();
    const canFind = () => !!entry() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly();

    return <View class="ml-auto shrink-0 flex-row items-center gap-1 px-2">
      <If when={showPreview()}>
        <IconButton icon="eye" label={entry()?.previewMode() ? "Edit source" : "Preview"}
          testID={isActive() ? `${props.testPrefix}-preview-toggle` : `${props.testPrefix}-preview-toggle-${slug}`}
          selected={!!entry()?.previewMode()}
          onPress={() => entry()?.previewMode.update((value) => !value)} />
      </If>
      <If when={showSave()}>
        <IconButton icon="save" label="Save file"
          testID={isActive() ? `${props.testPrefix}-save` : `${props.testPrefix}-save-${slug}`}
          disabled={!!entry()?.saving()}
          onPress={() => { void props.buffers.save(path); }} />
      </If>
      <If when={canFind() && isActive()}>
        <IconButton icon="search" label={props.find.open() ? "Close find" : "Find in file"}
          testID={`${props.testPrefix}-find`} selected={props.find.open()}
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
        onPress={() => openTabMenu(path)} />
      <If when={isTopRight() && !!props.trailingActions}>
        {props.trailingActions?.()}
      </If>
    </View>;
  }

  function renderPanel(panel: { id: string }) {
    const path = panel.id;
    const slug = slugifyId(path);
    const entry = () => props.buffers.entry(path);
    const isActive = () => props.activePath() === path;
    const openExternal = () => props.onOpenWithDefaultApp?.(path);

    return <View class="h-full min-h-0 flex-col bg-terminal-background"
      onTouchStartCapture={() => { if (props.activePath() !== path) props.onSelectTab(path); }}>
      <If when={!entry() || entry()!.loading()}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Loading file…</Type>
        </View>
      </If>
      <If when={!!entry() && !entry()!.loading() && !!entry()!.fileNote()}>
        <View class="flex-1 items-center justify-center gap-2 px-6">
          <Type role="body" tone="muted-foreground" class="text-center">{entry()!.fileNote()}</Type>
          <If when={!!props.onOpenWithDefaultApp}>
            <Action testID={isActive() ? `${props.testPrefix}-open-with` : `${props.testPrefix}-open-with-${slug}`}
              onPress={openExternal}>Open with default app</Action>
          </If>
        </View>
      </If>
      <If when={!!entry() && !entry()!.loading() && !entry()!.fileNote() && entry()!.previewMode()}>
        <FilePreview kind={previewKind(path)}
          url={path.toLowerCase().endsWith(".svg") && !entry()!.readOnly()
            ? `data:image/svg+xml,${encodeURIComponent(entry()!.text())}`
            : entry()!.previewUrl()}
          text={entry()!.text()} openWith={openExternal} />
      </If>
      <If when={!!entry() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode()}>
        <Editor testID={isActive() ? props.editorTestID : `${props.editorTestID}-${slug}`}
          class="min-h-0 flex-1" value={entry()!.text()} language={path}
          ref={(ref) => entry()?.editor.set(ref)}
          readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
          lineHeight={token("leading-body") + 4} decorations={entry()!.lineMarks()} gutterDecorationsWidth={4}
          search={isActive() ? props.find.search() : null}
          onFocus={() => { if (props.activePath() !== path) props.onSelectTab(path); }}
          onChange={({ value }) => entry()?.text.set(value)}
          onSelectionChange={({ selections }) => {
            const primary = selections[selections.length - 1];
            if (primary) entry()?.cursor.set({ line: primary.head.line + 1, column: primary.head.column + 1 });
          }}
          onSearchChange={({ result }) => { if (isActive()) props.find.result.set(result); }}
          onFindWithSelection={({ query }) => {
            props.onSelectTab(path);
            props.find.openWith(query);
          }} />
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
          layout.set(next);
          props.onReorderTabs?.(panelsOf(next));
          const currentActive = props.activePath();
          const displayed = new Set(groupsOf(next.center).map((g) => g.panels[g.activeIndex ?? 0]));
          if (!currentActive || !displayed.has(currentActive)) {
            const group = currentActive ? groupsOf(next.center).find((g) => g.panels.includes(currentActive)) : groupsOf(next.center)[0];
            const picked = group?.panels[group.activeIndex ?? 0] ?? panelsOf(next)[0];
            if (picked) props.onSelectTab(picked);
          }
        }}
        panels={props.openTabs().map((id) => ({ id, closable: false, zoomable: false }))}
        renderPanel={renderPanel}
        renderTab={renderTab}
        renderToolbar={renderToolbar}
        renderDragPreview={(tab) => <View class="h-(--height-toolbar) flex-row items-center rounded-(--radius-control) border border-border bg-popover px-3 opacity-90">
          <Type role="body">{labels().get(tab.panel)?.title ?? tab.panel}</Type>
        </View>}
        groupClass="bg-terminal-background"
        tabBarClass="flex-row h-(--height-toolbar) items-center justify-between bg-editor-tab-bar border-b border-border"
        tabBarStyle={{ paddingLeft: leading() ? 36 : 0 }}
        tabClass="h-(--height-toolbar) cursor-pointer border-r border-border/60 selected:bg-editor-tab-active hover:bg-tab-hover"
        contentClass="bg-terminal-background"
        dropIndicatorClass="bg-primary/15 border border-ring"
        handleClass={resizeHandleClass}
        handleAccessibilityLabel="Resize editor panes" />
      <If when={!!leading()}>
        <View class="absolute left-0 top-0 h-(--height-toolbar) w-9 items-center justify-center border-b border-r border-border bg-editor-tab-bar">
          {leading()}
        </View>
      </If>
    </If>
  </View>;
}
