import { batch, computed, effect, signal, token } from "nsh";
import { Runtime, Sessions } from "termlevel/native";
import { geometry, minimum, panes, updateNode, type Pane, type Rect, type Size, type TilingState } from "../tiling";
import type { EditorPanelMode, GitView, SnapshotPreferences, WorkspaceSnapshot } from "../workspace-snapshot";
import { createRepositoryPreferences } from "../repository-preferences";
import { swapTerminal } from "./swap-terminal";
import { createFiles } from "./files";
import { createStandaloneEditor } from "./standalone-editor";
import { createLinkSettings } from "./links";
import { initialWorkspace } from "./initial";
import { groupOperations } from "./groups";
import { createRuntimeRegistry, extractRuntime, splitTabPatch, type TabRuntime } from "./runtime";
import { createTilingOps } from "./tiling-ops";
import { buildWorkspaceSnapshot } from "./snapshot";
import type { SessionTransport, Tab, TabGroup, WorkspaceOptions } from "./types";

export type { SessionTransport, Tab, TabActivity, TabGroup, TabProgress, TabStatus, WorkspaceOptions } from "./types";
export type { TabRuntime } from "./runtime";

export interface EditorCommandTarget {
  save(): void;
  find(): void;
  closeActiveTab(): void;
  toggleTree?(): void;
}

export function createWorkspace(transport?: SessionTransport, options: WorkspaceOptions = {}) {
  const { snapshot, groups, tabs, NO_LAYOUT, layoutKey, layouts, initialActiveId, workspaceKey, ...counters } = initialWorkspace(transport, options);
  let { sequence, layoutSequence } = counters;

  // Separate runtime telemetry into per-session signals so OSC updates never
  // clone `tabs()` or trigger workspace persistence serialization.
  const initialRuntime = new Map<string, TabRuntime>();
  const structuralInitial: Tab[] = [];
  for (const item of tabs()) {
    const { structural, runtime } = extractRuntime(item);
    structuralInitial.push(structural);
    initialRuntime.set(item.id, runtime);
  }
  tabs.set(structuralInitial);
  const runtime = createRuntimeRegistry(initialRuntime);

  const repositories = createRepositoryPreferences(snapshot?.gitRepositories ?? {}, () => groups().map((group) => group.id));
  const savedFiles = snapshot?.files ?? {};
  const fileViews = createFiles({});
  const standalone = createStandaloneEditor();
  let activeEditorTarget: EditorCommandTarget | null = null;
  const registerEditorTarget = (target: EditorCommandTarget) => {
    activeEditorTarget = target;
    return () => { if (activeEditorTarget === target) activeEditorTarget = null; };
  };
  const editorActions: EditorCommandTarget = {
    save: () => activeEditorTarget?.save(),
    find: () => activeEditorTarget?.find(),
    closeActiveTab: () => activeEditorTarget?.closeActiveTab(),
    toggleTree: () => activeEditorTarget?.toggleTree?.(),
  };
  const filesShowing = computed(() => !!fileViews.files()[workspaceKey()]?.showing);
  const activeGitView = computed<GitView | null>(() => {
    const view = fileViews.files()[workspaceKey()];
    if (!view?.showing) return null;
    return view.panelMode === "changes" || view.panelMode === "history" ? view.panelMode : null;
  });
  const editorShowing = computed(() => workspaceKey() === "" && standalone.state().showing);
  const canvasBlocked = computed(() => filesShowing() || editorShowing());
  // A sidebar choice outside the current split fills the canvas alone. The split tree stays put.
  const foreground = signal<string | null>(null);
  const tabsById = computed(() => new Map(tabs().map((t) => [t.id, t])));
  const groupsById = computed(() => new Map(groups().map((g) => [g.id, g])));

  const tiling = computed(() => {
    const id = foreground();
    const current = id ? tabsById().get(id) : undefined;
    const stored = layouts()[workspaceKey()] ?? NO_LAYOUT;
    const open = panes(stored.root);
    if (id && current && layoutKey(current.groupId) === workspaceKey() && open.length >= 2 && !open.some((p) => p.sessionId === id)) {
      const paneId = `solo-${id}`;
      return { root: { kind: "pane" as const, id: paneId, sessionId: id }, focusedPaneId: paneId, zoomed: false };
    }
    return stored;
  });
  const paneList = computed(() => panes(tiling().root));
  const paneBySession = computed(() => new Map(paneList().map((p) => [p.sessionId, p])));
  const activeId = computed(() => paneList().find((p) => p.id === tiling().focusedPaneId)?.sessionId ?? null);
  const inputBlocked = signal(false);
  const cellWidth = signal(0);
  const canvasSize = signal<Size>({ width: 0, height: 0 });
  const recent: string[] = [];
  const expanded = signal(snapshot?.expanded ?? true);
  const links = createLinkSettings(snapshot);
  const savedWidth = snapshot?.sidebarWidth;
  const sidebarWidth = signal(savedWidth != null ? Math.min(288, Math.max(176, savedWidth)) : token("width-sidebar"));
  const savedFont = snapshot?.fontSize;
  const fontSize = signal(savedFont != null ? Math.min(24, Math.max(10, savedFont)) : token("text-terminal"));
  const clipboardRead = signal(false);
  effect(() => { Sessions.setClipboardRead(clipboardRead()); });
  const scrollStep = Runtime.scrollbackStep();
  const savedScrollback = snapshot?.scrollback;
  const scrollback = signal(savedScrollback != null && scrollStep > 0
    ? Math.min(Runtime.scrollbackMax(), Math.max(Runtime.scrollbackMin(), Math.round(savedScrollback / scrollStep) * scrollStep))
    : Runtime.scrollbackLimit());
  effect(() => { Sessions.setScrollback(scrollback()); });

  const tabStructural = (id: string) => tabsById().get(id);
  const tab = (id: string): Tab | undefined => {
    const base = tabsById().get(id);
    if (!base) return undefined;
    return { ...base, ...runtime.get(id) };
  };
  const group = (id: string) => groupsById().get(id);
  const groupTitle = (id: string | null) => id ? group(id)?.title.trim() || "Untitled group" : "Ungrouped";
  const activeTab = computed(() => {
    const id = activeId();
    return id ? tab(id) : undefined;
  });
  const paneMinimum = computed(() => ({
    width: (cellWidth() || fontSize()) * 40 + token("padding-terminal") * 2,
    height: (fontSize() + token("line-gap-terminal")) * 8 + token("height-toolbar") + token("padding-terminal"),
  }));
  const fullGeometry = computed(() => geometry(tiling().root, { x: 0, y: 0, ...canvasSize() }, paneMinimum(), token("gap-pane")));
  const constrained = computed(() => {
    const size = minimum(tiling().root, paneMinimum(), token("gap-pane"));
    return paneList().length > 1 && (canvasSize().width < size.width || canvasSize().height < size.height);
  });
  const projected = computed(() => {
    if (!tiling().zoomed && !constrained()) return fullGeometry().frames;
    return new Map<string, Rect>(tiling().focusedPaneId ? [[tiling().focusedPaneId!, { x: 0, y: 0, ...canvasSize() }]] : []);
  });
  const paneForSession = (id: string): Pane | undefined => paneBySession().get(id);
  const frameForSession = (id: string) => { const pane = paneForSession(id); return pane ? projected().get(pane.id) : undefined; };
  function setCanvasSize(size: Size) {
    if (size.width !== canvasSize().width || size.height !== canvasSize().height) canvasSize.set(size);
  }

  function patchTab(id: string, patch: Partial<Omit<Tab, "id">>) {
    const { structural, runtime: rtPatch, hasStructural, hasRuntime } = splitTabPatch(patch);
    if (hasRuntime) runtime.patch(id, rtPatch);
    if (hasStructural) {
      const current = tabsById().get(id);
      if (!current) return;
      let changed = false;
      for (const [key, value] of Object.entries(structural)) {
        if ((current as unknown as Record<string, unknown>)[key] !== value) {
          changed = true;
          break;
        }
      }
      if (changed) tabs.update((all) => all.map((t) => t.id === id ? { ...t, ...structural } : t));
    }
  }
  const patchGroup = (id: string, patch: Partial<Omit<TabGroup, "id">>) =>
    groups.update((all) => all.map((g) => g.id === id ? { ...g, ...patch } : g));
  const layoutOf = (key: string) => layouts()[key] ?? NO_LAYOUT;
  function setLayout(key: string, state: TilingState) {
    layouts.update((all) => ({ ...all, [key]: state }));
  }

  function leaveActiveEditor(
    target: { kind: "files"; id: string } | { kind: "standalone" } | { kind: "terminal"; groupKey: string } | { kind: "switch-workspace"; id: string },
    proceed: () => void,
  ): boolean {
    if (editorShowing() && target.kind !== "standalone" && standalone.unsaved()) {
      return standalone.hide(proceed);
    }
    const currentKey = workspaceKey();
    if (
      filesShowing()
      && currentKey
      && !((target.kind === "files" || target.kind === "switch-workspace") && target.id === currentKey)
      && fileViews.unsaved()
    ) {
      const leavingSameGroup = target.kind === "terminal" && target.groupKey === currentKey;
      return leavingSameGroup
        ? fileViews.hide(currentKey, proceed)
        : fileViews.guardSwitch(currentKey, proceed);
    }
    proceed();
    return true;
  }

  function requestAppQuit(onProceed?: () => void): boolean {
    if (editorShowing() && standalone.unsaved()) {
      standalone.leave.set({ action: "quit", then: onProceed });
      return false;
    }
    const currentKey = workspaceKey();
    if (filesShowing() && currentKey && fileViews.unsaved()) {
      fileViews.leave.set({ id: currentKey, action: "quit", then: onProceed });
      return false;
    }
    return true;
  }

  function selectGroup(id: string) {
    if (!group(id)) return;
    leaveActiveEditor({ kind: "switch-workspace", id }, () => {
      batch(() => {
        standalone.hide();
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
        if (!fileViews.files()[id]?.showing && !layoutOf(id).root) {
          const first = tabs().find((item) => item.groupId === id);
          if (first) applySelect(first.id, true);
        }
      });
    });
  }

  function selectUngrouped() {
    if (workspaceKey() === "" && !editorShowing()) return;
    leaveActiveEditor({ kind: "switch-workspace", id: "" }, () => {
      batch(() => {
        standalone.hide();
        workspaceKey.set("");
        if (!layoutOf("").root) {
          const first = tabs().find((item) => !item.groupId);
          if (first) applySelect(first.id, true);
        }
      });
    });
  }

  function openGitView(kind: GitView, id = workspaceKey()) {
    openFiles(id, kind);
  }

  function openFiles(id = workspaceKey(), mode?: EditorPanelMode) {
    if (!group(id)) return;
    leaveActiveEditor({ kind: "files", id }, () => {
      batch(() => {
        standalone.hide();
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
        fileViews.show(id, mode);
      });
    });
  }

  function revealFileInGroup(id: string, relative: string, line?: number, column?: number): boolean {
    if (!id || !group(id)) return false;
    let opened = false;
    leaveActiveEditor({ kind: "files", id }, () => {
      batch(() => {
        standalone.hide();
        if (!fileViews.openRelative(id, relative, line, column)) return;
        opened = true;
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
      });
    });
    return opened;
  }

  function openEditorFile(path: string, line?: number, column?: number): boolean {
    if (!path) return false;
    let opened = false;
    leaveActiveEditor({ kind: "standalone" }, () => {
      batch(() => {
        const key = workspaceKey();
        if (key) fileViews.hide(key);
        if (!standalone.openFile(path, line, column)) return;
        opened = true;
        workspaceKey.set("");
      });
    });
    return opened;
  }

  function showEditor() {
    if (!standalone.state().open) return;
    leaveActiveEditor({ kind: "standalone" }, () => {
      batch(() => {
        const key = workspaceKey();
        if (key) fileViews.hide(key);
        workspaceKey.set("");
        standalone.show();
      });
    });
  }

  function closeEditor() {
    standalone.close();
  }

  function closeFiles(id: string) {
    fileViews.close(id);
  }

  function closeGitView(id: string, _kind: GitView) {
    fileViews.close(id);
  }

  function applySelect(id: string, acknowledge: boolean) {
    const currentTab = tabStructural(id);
    if (!currentTab) return;
    const observedRevision = runtime.peek(id).statusRevision;
    batch(() => {
      const key = layoutKey(currentTab.groupId);
      standalone.hide();
      if (key) fileViews.hide(key);
      if (workspaceKey() !== key) workspaceKey.set(key);
      const state = layoutOf(key);
      const open = panes(state.root);
      const existing = open.find((p) => p.sessionId === id);
      if (existing) {
        foreground.set(null);
        if (state.focusedPaneId !== existing.id) setLayout(key, { ...state, focusedPaneId: existing.id });
      } else if (open.length >= 2) {
        // The split stays intact. The chosen terminal takes the whole canvas.
        foreground.set(id);
      } else {
        foreground.set(null);
        const focused = open.find((p) => p.id === state.focusedPaneId) ?? open[0];
        if (state.root && focused) {
          setLayout(key, { ...state, root: updateNode(state.root, focused.id, () => ({ ...focused, sessionId: id })), focusedPaneId: focused.id });
        } else {
          const pane = tilingOps.nextPane(id);
          setLayout(key, { root: pane, focusedPaneId: pane.id, zoomed: false });
        }
      }
      const old = recent.indexOf(id);
      if (old >= 0) recent.splice(old, 1);
      recent.unshift(id);
      if (runtime.peek(id).bell) runtime.patch(id, { bell: false });
      if (currentTab.groupId) patchGroup(currentTab.groupId, { collapsed: false });
    });
    if (acknowledge && observedRevision != null) Sessions.acknowledge(id, observedRevision);
  }

  function select(id: string, acknowledge = true) {
    const currentTab = tabStructural(id);
    if (!currentTab) return;
    leaveActiveEditor({ kind: "terminal", groupKey: layoutKey(currentTab.groupId) }, () => applySelect(id, acknowledge));
  }

  function addTab(groupId: string | null = null, focus = true, directory = "") {
    sequence++;
    const destination = groupId ? group(groupId) : undefined;
    // With no active terminal, a new one starts in the home folder.
    const active = activeId() ? tabStructural(activeId()!) : undefined;
    const cwd = directory || destination?.cwd || active?.liveCwd || active?.cwd || "~";
    const session = transport?.open(cwd);
    const id = session?.id ?? `tab-${sequence}`;
    const validGroup = destination ? groupId : null;
    const fullTab: Tab = {
      ...session,
      id,
      title: session?.title || `Terminal ${sequence}`,
      groupId: validGroup,
      pinned: false,
      cwd: session?.cwd ?? cwd,
      liveCwd: session?.currentCwd ?? undefined,
      iconName: session?.iconName,
      context: session?.context ?? undefined,
      comment: session?.comment,
      userVars: session?.userVars,
      mouseShape: session?.mouseShape,
      atPrompt: session?.atPrompt,
      status: session?.status,
      statusRevision: session?.statusRevision,
      shellPhase: session?.shellPhase,
      lastCommand: session?.lastCommand ?? undefined,
      lastExitCode: session?.lastExitCode ?? undefined,
    };
    const { structural, runtime: rt } = extractRuntime(fullTab);
    batch(() => {
      runtime.seed(id, rt);
      tabs.update((all) => [...all, structural]);
      if (focus) select(id);
    });
    return id;
  }

  const tilingOps = createTilingOps({
    tabs, layouts, workspaceKey, foreground, canvasSize, tiling, paneList, paneMinimum,
    fullGeometry, constrained, projected, paneForSession, tab: tabStructural, group, activeTab,
    layoutKey, layoutOf, setLayout, patchTab, patchGroup, select, addTab,
    nextLayoutId: () => ++layoutSequence,
  });

  function closeTabs(ids: string[]) {
    const valid = ids.filter((id) => !!tabStructural(id));
    if (!valid.length) return;
    for (const id of valid) {
      transport?.close(id);
      runtime.remove(id);
    }
    batch(() => {
      const closing = new Set(valid);
      const keys = new Set(valid.map((id) => layoutKey(tabStructural(id)?.groupId)));
      tabs.update((all) => all.filter((t) => !closing.has(t.id)));
      for (const key of keys) tilingOps.pruneLayout(key, closing);
      // A background shell exiting must not replace the open Editor view.
      if (filesShowing() || editorShowing()) return;
      const active = layoutOf(workspaceKey());
      const still = panes(active.root);
      if (still.length) {
        const focus = still.find((p) => p.id === active.focusedPaneId) ?? still[0];
        select(focus.sessionId);
        return;
      }
      const key = workspaceKey();
      const sibling = recent.find((id) => tabStructural(id) && layoutKey(tabStructural(id)?.groupId) === key)
        ?? tabs().find((t) => layoutKey(t.groupId) === key)?.id;
      if (sibling) { select(sibling); return; }
      const fallback = recent.find((id) => !!tabStructural(id)) ?? tabs()[0]?.id;
      if (fallback) select(fallback);
      else { foreground.set(null); workspaceKey.set(""); }
    });
  }
  function closeTab(id: string) { closeTabs([id]); }
  /** Explicitly terminate every open terminal session in the workspace and daemon. */
  function closeAllTabs() {
    const ids = tabs().map((item) => item.id);
    if (ids.length) closeTabs(ids);
    if (transport) Sessions.shutdown();
  }
  /** A shell that exits 0, including Ctrl+D on an empty line, leaves no pane behind. */
  function closeCleanExit(id: string) { closeTab(id); }

  const { addGroup, ungroup: rawUngroup, closeGroup, placeTab, inSplit, moveTab, combineTabs, togglePin, step, reorder } = groupOperations({
    groups, tabs, expanded, workspaceKey, layouts, activeId, nextSequence: () => ++sequence,
    tab: tabStructural, group, addTab, closeTabs, layoutOf, layoutKey, layoutSessions: tilingOps.layoutSessions,
    placeSplit: tilingOps.placeSplit, select, forgetSession: tilingOps.forgetSession, patchGroup,
    nextPane: tilingOps.nextPane, setLayout, forgetFiles: fileViews.forget,
  });

  function ungroup(id: string) {
    if (workspaceKey() === id && filesShowing() && fileViews.unsaved()) {
      fileViews.close(id, () => rawUngroup(id));
      return;
    }
    rawUngroup(id);
  }

  function snapshotFile(preferences: SnapshotPreferences): WorkspaceSnapshot {
    return buildWorkspaceSnapshot({
      groups: groups(),
      tabs: tabs(),
      layouts: layouts(),
      activeTabId: activeId(),
      workspaceKey: workspaceKey(),
      repositoryPreferences: repositories.repositoryPreferences(),
      files: fileViews.files(),
      expanded: expanded(),
      sidebarWidth: sidebarWidth(),
      fontSize: fontSize(),
      scrollback: scrollback(),
      linkFields: links.snapshotFields(),
      preferences,
    });
  }

  // Restoring is not a user selection: keep the saved focus and collapsed groups,
  // and do not acknowledge program status the user has not seen.
  if (initialActiveId) select(initialActiveId, false);
  if (snapshot) {
    // Restoring saved Editor views happens after the initial selection, which
    // otherwise counts as choosing a terminal and closes it.
    fileViews.files.set(savedFiles);
    if (!snapshot.workspaceKey || group(snapshot.workspaceKey)) workspaceKey.set(snapshot.workspaceKey);
    for (const saved of snapshot.groups) {
      if (saved.collapsed !== group(saved.id)?.collapsed) patchGroup(saved.id, { collapsed: saved.collapsed });
    }
  }

  return {
    tabs, groups, activeId, activeTab, expanded, sidebarWidth, fontSize, scrollback, clipboardRead, workspaceKey, snapshot: snapshotFile,
    ...links,
    ...repositories, activeGitView, files: fileViews.files, filesShowing, openFiles, closeFiles, revealFileInGroup,
    openFilesTab: fileViews.openTab, closeFilesTab: fileViews.closeTab, setFilesMode: fileViews.setMode,
    patchFiles: fileViews.patch, filesPreviewModes: fileViews.previewModes, setFilesPreviewMode: fileViews.setPreviewMode, filesUnsaved: fileViews.unsaved, filesDirtyPaths: fileViews.dirtyPaths, filesLeave: fileViews.leave, releaseFiles: fileViews.release, filesReveal: fileViews.revealFile, filesRevealState: fileViews.reveal, clearFilesReveal: fileViews.clearReveal,
    standaloneEditor: standalone.state, standalonePreviewModes: standalone.previewModes, setStandalonePreviewMode: standalone.setPreviewMode, editorShowing, openEditorFile, showEditor, closeEditor,
    selectStandaloneTab: standalone.selectTab, closeStandaloneTab: standalone.closeTab, setStandaloneTabs: standalone.setTabs,
    standaloneUnsaved: standalone.unsaved, standaloneDirtyPaths: standalone.dirtyPaths, standaloneLeave: standalone.leave, releaseStandaloneEditor: standalone.release,
    standaloneRevealState: standalone.reveal, clearStandaloneReveal: standalone.clearReveal,
    registerEditorTarget, editorActions, requestAppQuit,
    canvasBlocked, selectGroup, selectUngrouped, openGitView, closeGitView,
    tiling, paneList, inputBlocked, cellWidth, canvasSize, setCanvasSize, paneMinimum, fullGeometry, constrained, projected,
    paneForSession, frameForSession,
    focusPane: tilingOps.focusPane, canSplit: tilingOps.canSplit, splitTerminal: tilingOps.splitTerminal, hidePane: tilingOps.hidePane,
    toggleZoom: tilingOps.toggleZoom, focusDirection: tilingOps.focusDirection, layoutSessions: tilingOps.layoutSessions,
    placeSplit: tilingOps.placeSplit, inSplit, splitTabs: tilingOps.splitTabs, swapTerminal: swapTerminal(tabs, layouts, workspaceKey, select),
    resizeSplit: tilingOps.resizeSplit, resizeDirection: tilingOps.resizeDirection, equalizeLayout: tilingOps.equalizeLayout,
    paneDrag: tilingOps.paneDrag, dropLayout: tilingOps.dropLayout, layoutMessage: tilingOps.layoutMessage, resizing: tilingOps.resizing,
    canvasOrigin: tilingOps.canvasOrigin, dropPreview: tilingOps.dropPreview, beginPaneDrag: tilingOps.beginPaneDrag,
    trackPaneDrag: tilingOps.trackPaneDrag, finishPaneDrag: tilingOps.finishPaneDrag, cancelPaneDrag: tilingOps.cancelPaneDrag,
    tab, tabStructural, tabRuntime: runtime.get, group, groupTitle, patchTab, patchGroup, select, addTab, closeTab, closeAllTabs, closeCleanExit, addGroup,
    recentTerminals: () => recent.filter((id) => !!tabStructural(id)),
    ungroup, closeGroup, moveTab, placeTab, combineTabs, togglePin, step, reorder,
  };
}
export type Workspace = ReturnType<typeof createWorkspace>;
