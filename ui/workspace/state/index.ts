import { batch, computed, signal, token } from "nsh";
import { Sessions } from "termlevel/native";
import { geometry, minimum, panes, updateNode, type Pane, type Rect, type Size, type TilingState } from "../tiling";
import type { EditorPanelMode, GitView, WorkspaceSnapshot } from "../workspace-snapshot";
import { createRepositoryPreferences } from "../repository-preferences";
import { groupHostId, homeWorkspaceHostId, homeWorkspaceKey, isHomeWorkspaceKey, normalizeHostId, resolveTabHostId, sessionHostId } from "../../hosts";
import { createSessionStore, createSettingsStore, parseSettingsRecord, resolveNewTabCwd } from "../../state";
import { swapTerminal } from "./swap-terminal";
import { createFiles } from "./files";
import { createSearchTabs } from "./search-tabs";
import { createStandaloneEditor } from "./standalone-editor";
import { createViewActions } from "./views";
import { initialWorkspace } from "./initial";
import { groupOperations } from "./groups";
import { createRuntimeRegistry, extractRuntime, splitTabPatch, type TabRuntime } from "./runtime";
import { createTilingOps } from "./tiling-ops";
import { buildWorkspaceSnapshot } from "./snapshot";
import { daemonGroupId, syncGroupToDaemon, syncInitialWorkspaceToDaemon, tabFromSession } from "./daemon-sync";
import { remoteSyncOperations } from "./remote-sync";
import type { DaemonGroupMeta, SessionListItem, SessionTransport, Tab, TabGroup, WorkspaceOptions } from "./types";

export {
  daemonGroupId,
  groupHostId,
  isRemoteGroup,
  isRemoteSession,
  normalizeGroupColor,
  sessionHostId,
} from "./daemon-sync";
export type { FilesLeave, FilesReveal } from "./files";
export type { DaemonGroupMeta, SessionListItem, SessionTransport, Tab, TabActivity, TabGroup, TabProgress, TabStatus, WorkspaceOptions } from "./types";
export type { TabRuntime } from "./runtime";

export interface EditorCommandTarget {
  save(): void;
  find(): void;
  replace?(): void;
  goToLine?(): void;
  openSymbolOutline?(): void;
  navigateBack?(): void;
  navigateForward?(): void;
  stepGitChange?(delta: 1 | -1): void;
  stepTab?(delta: 1 | -1): void;
  reopenClosedTab?(): void;
  togglePreview?(): void;
  closeActiveTab(): void;
  toggleTree?(): void;
  refresh?(): void | Promise<void>;
}

export function createWorkspace(transport?: SessionTransport, options: WorkspaceOptions = {}) {
  const { snapshot, groups, tabs, NO_LAYOUT, layoutKey, tabLayoutKey, layouts, initialActiveId, workspaceKey, ...counters } = initialWorkspace(transport, options);
  const settings = options.settings
    ?? createSettingsStore(snapshot ? parseSettingsRecord(snapshot as unknown as Record<string, unknown>) : null);
  const session = options.session ?? createSessionStore();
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
  const fileViews = createFiles({}, session, workspaceKey);
  const searchTabs = createSearchTabs();
  const standalone = createStandaloneEditor(session);
  let activeEditorTarget: EditorCommandTarget | null = null;
  const registerEditorTarget = (target: EditorCommandTarget) => {
    activeEditorTarget = target;
    return () => { if (activeEditorTarget === target) activeEditorTarget = null; };
  };
  const editorActions: EditorCommandTarget = {
    save: () => activeEditorTarget?.save(),
    find: () => activeEditorTarget?.find(),
    replace: () => activeEditorTarget?.replace?.(),
    goToLine: () => activeEditorTarget?.goToLine?.(),
    openSymbolOutline: () => activeEditorTarget?.openSymbolOutline?.(),
    navigateBack: () => activeEditorTarget?.navigateBack?.(),
    navigateForward: () => activeEditorTarget?.navigateForward?.(),
    stepGitChange: (delta) => activeEditorTarget?.stepGitChange?.(delta),
    stepTab: (delta) => activeEditorTarget?.stepTab?.(delta),
    reopenClosedTab: () => activeEditorTarget?.reopenClosedTab?.(),
    togglePreview: () => activeEditorTarget?.togglePreview?.(),
    closeActiveTab: () => activeEditorTarget?.closeActiveTab(),
    toggleTree: () => activeEditorTarget?.toggleTree?.(),
    refresh: () => activeEditorTarget?.refresh?.(),
  };
  const filesShowing = computed(() => !!fileViews.files()[workspaceKey()]?.showing);
  const searchShowing = computed(() => !!searchTabs.tabs()[workspaceKey()]?.showing);
  const activeGitView = computed<GitView | null>(() => {
    const view = fileViews.files()[workspaceKey()];
    if (!view?.showing) return null;
    return view.panelMode === "changes" || view.panelMode === "history" ? view.panelMode : null;
  });
  const editorShowing = computed(() => workspaceKey() === "" && standalone.state().showing);
  const canvasBlocked = computed(() => filesShowing() || editorShowing() || searchShowing());
  // A sidebar choice outside the current split fills the canvas alone. The split tree stays put.
  const foreground = signal<string | null>(null);
  const tabsById = computed(() => new Map(tabs().map((t) => [t.id, t])));
  const groupsById = computed(() => new Map(groups().map((g) => [g.id, g])));

  const tiling = computed(() => {
    const id = foreground();
    const current = id ? tabsById().get(id) : undefined;
    const stored = layouts()[workspaceKey()] ?? NO_LAYOUT;
    const open = panes(stored.root);
    if (id && current && tabLayoutKey(current) === workspaceKey() && open.length >= 2 && !open.some((p) => p.sessionId === id)) {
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
  const savedWidth = snapshot?.sidebarWidth;
  const sidebarWidth = signal(savedWidth != null ? Math.min(288, Math.max(176, savedWidth)) : token("width-sidebar"));
  const { fontSize, scrollback, cursorStyle, openLinkEditor, openLinkCommand, linkSchemes, linkUrls, linkPaths, linkRules, linkSettingsJson } = settings;
  const { clipboardRead } = session;

  const tabStructural = (id: string) => tabsById().get(id);
  const tab = (id: string): Tab | undefined => {
    const base = tabsById().get(id);
    if (!base) return undefined;
    return { ...base, ...runtime.get(id) };
  };
  const group = (id: string) => groupsById().get(id);
  const groupTitle = (id: string | null) => id && !isHomeWorkspaceKey(id) ? group(id)?.title.trim() || "Untitled group" : "~";
  const activeTab = computed(() => {
    const id = activeId();
    return id ? tabStructural(id) : undefined;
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
  function patchGroup(id: string, patch: Partial<Omit<TabGroup, "id">>) {
    let updated: TabGroup | undefined;
    groups.update((all) => all.map((g) => {
      if (g.id !== id) return g;
      updated = { ...g, ...patch };
      return updated;
    }));
    if (updated && (patch.title !== undefined || patch.cwd !== undefined || patch.color !== undefined)) {
      syncGroupToDaemon(transport, updated);
    }
  }
  const layoutOf = (key: string) => layouts()[key] ?? NO_LAYOUT;
  function setLayout(key: string, state: TilingState) {
    layouts.update((all) => ({ ...all, [key]: state }));
  }

  const {
    leaveActiveEditor, requestAppQuit, registerCloseTabGuard, requestCloseTab, openFiles, openGitView,
    revealFileInGroup, revealDirectoryInGroup, openEditorFile, showEditor,
    closeEditor, closeFiles, closeGitView, openSearchTab, showSearchTab,
    closeSearchTab, updateSearchTab,
  } = createViewActions({
    workspaceKey, filesShowing, editorShowing, fileViews, standalone, searchTabs, session, settings, group, patchGroup,
    closeTabDirect: (id: string) => closeTab(id),
  });

  function selectGroup(id: string) {
    if (!group(id)) return;
    leaveActiveEditor({ kind: "switch-workspace", id }, () => {
      batch(() => {
        standalone.hide();
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
        if (!fileViews.files()[id]?.showing && !searchTabs.tabs()[id]?.showing && !layoutOf(id).root) {
          const first = tabs().find((item) => item.groupId === id);
          if (first) applySelect(first.id, true);
        }
      });
    });
  }

  function selectUngrouped(hostId = "local") {
    const targetHost = normalizeHostId(hostId);
    const targetKey = homeWorkspaceKey(targetHost);
    if (workspaceKey() === targetKey && !editorShowing() && !searchShowing()) return;
    leaveActiveEditor({ kind: "switch-workspace", id: targetKey }, () => {
      batch(() => {
        standalone.hide();
        searchTabs.hide(targetKey);
        workspaceKey.set(targetKey);
        const fg = foreground();
        if (fg && tabLayoutKey(tabStructural(fg)) !== targetKey) foreground.set(null);
        if (!layoutOf(targetKey).root) {
          const first = tabs().find((item) => !item.groupId && sessionHostId(item.id) === targetHost);
          if (first) applySelect(first.id, true);
        }
      });
    });
  }

  function applySelect(id: string, acknowledge: boolean) {
    const currentTab = tabStructural(id);
    if (!currentTab) return;
    const observedRevision = runtime.peek(id).statusRevision;
    batch(() => {
      const key = tabLayoutKey(currentTab);
      standalone.hide();
      searchTabs.hide(key);
      if (!isHomeWorkspaceKey(key)) fileViews.hide(key);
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
    leaveActiveEditor({ kind: "terminal", groupKey: tabLayoutKey(currentTab) }, () => applySelect(id, acknowledge));
  }

  function addTab(groupId: string | null = null, focus = true, directory = "", hostId?: string) {
    sequence++;
    const destination = groupId ? group(groupId) : undefined;
    const targetHostId = destination?.hostId ?? hostId;
    const active = activeId() ? tabStructural(activeId()!) : undefined;
    const cwd = resolveNewTabCwd({
      explicitDirectory: directory, groupCwd: destination?.cwd, targetHostId,
      activeTabCwd: active?.liveCwd || active?.cwd, activeTabHostId: active ? resolveTabHostId(active.id, active.groupId ? group(active.groupId) : undefined) : undefined,
      newTabDirectory: settings.newTabDirectory(), defaultWorkingDirectory: settings.defaultWorkingDirectory(),
    });
    const session = transport?.open(cwd, targetHostId, destination ? daemonGroupId(destination) : undefined);
    const { structural, runtime: rt } = extractRuntime(tabFromSession(session, {
      id: `tab-${sequence}`, title: `Terminal ${sequence}`, groupId: destination ? groupId : null, cwd,
    }));
    batch(() => {
      runtime.seed(structural.id, rt);
      tabs.update((all) => [...all, structural]);
      if (focus) select(structural.id);
    });
    return structural.id;
  }

  function attachSession(session: SessionListItem, groupId: string | null = null, focus = true) {
    const existing = tabStructural(session.id);
    if (existing) {
      if (focus) select(existing.id);
      return existing.id;
    }
    sequence++;
    const validGroup = groupId && group(groupId) ? groupId : null;
    const fullTab = tabFromSession(session, {
      id: session.id, title: `Terminal ${sequence}`, groupId: validGroup, cwd: session.cwd || "~",
    });
    const { structural, runtime: rt } = extractRuntime(fullTab);
    batch(() => {
      runtime.seed(structural.id, rt);
      tabs.update((all) => [...all, structural]);
      if (focus) select(structural.id);
    });
    return structural.id;
  }

  const tilingOps = createTilingOps({
    tabs, layouts, workspaceKey, foreground, canvasSize, tiling, paneList, paneMinimum,
    fullGeometry, constrained, projected, paneForSession, tab: tabStructural, group, activeTab,
    layoutKey, layoutOf, setLayout, patchTab, patchGroup, select, addTab,
    nextLayoutId: () => ++layoutSequence,
  });

  function removeTabs(ids: string[], mode: "close" | "detach" | "removed") {
    const valid = ids.filter((id) => !!tabStructural(id));
    if (!valid.length) return;
    const currentActive = activeId();
    const currentWorkspace = workspaceKey();
    const currentForeground = foreground();
    const currentHost = homeWorkspaceHostId(currentWorkspace) ?? groupHostId(group(currentWorkspace));
    const keys = new Set(valid.map((id) => tabLayoutKey(tabStructural(id))));
    for (const id of valid) {
      if (mode === "close") transport?.close(id);
      else if (mode === "detach") transport?.detach?.(id);
      runtime.remove(id);
    }
    batch(() => {
      const closing = new Set(valid);
      tabs.update((all) => all.filter((t) => !closing.has(t.id)));
      for (const key of keys) tilingOps.pruneLayout(key, closing);
      if (currentForeground && closing.has(currentForeground)) foreground.set(null);
      // A background shell exiting must not replace the open Editor or Search view,
      // nor disturb another workspace or an unaffected foreground solo terminal.
      if (filesShowing() || editorShowing() || searchShowing()) return;
      if (!keys.has(currentWorkspace)) return;
      if (currentForeground && !closing.has(currentForeground)) return;
      const active = layoutOf(currentWorkspace);
      const still = panes(active.root);
      if (still.length) {
        const focus = still.find((p) => p.id === active.focusedPaneId) ?? still[0];
        select(focus.sessionId);
        return;
      }
      const sibling = recent.find((id) => tabStructural(id) && tabLayoutKey(tabStructural(id)) === currentWorkspace)
        ?? tabs().find((t) => tabLayoutKey(t) === currentWorkspace)?.id;
      if (sibling) { select(sibling); return; }
      const onSameHost = (id: string) => {
        const t = tabStructural(id);
        return !!t && resolveTabHostId(t.id, t.groupId ? group(t.groupId) : undefined) === currentHost;
      };
      const fallback = recent.find(onSameHost)
        ?? tabs().find((t) => onSameHost(t.id))?.id
        ?? recent.find((id) => !!tabStructural(id))
        ?? tabs()[0]?.id;
      if (fallback) select(fallback);
      else { foreground.set(null); workspaceKey.set(""); }
    });
  }
  function closeTabs(ids: string[]) { removeTabs(ids, "close"); }
  function closeTab(id: string) { removeTabs([id], "close"); }
  function detachTabs(ids: string[]) { removeTabs(ids, "detach"); }
  function detachTab(id: string) { removeTabs([id], "detach"); }
  /** A shell that exits 0, including Ctrl+D on an empty line, leaves no pane behind. */
  function closeCleanExit(id: string) { closeTab(id); }
  /** A session closed by the daemon (e.g. from another client or CLI) drops from UI without re-sending close. */
  function closeRemoved(id: string) { removeTabs([id], "removed"); }

  /** Removes every local workspace group and tab owned by a removed or unconfigured
   *  remote host without sending close/detach RPCs to an unreachable daemon. */
  function purgeHost(hostId: string) {
    if (!hostId || hostId === "local") return;
    const groupIds = groups().filter((g) => groupHostId(g) === hostId).map((g) => g.id);
    const groupIdSet = new Set(groupIds);
    const tabIds = tabs()
      .filter((t) => resolveTabHostId(t.id, t.groupId ? group(t.groupId) : undefined) === hostId)
      .map((t) => t.id);
    batch(() => {
      if (tabIds.length > 0) removeTabs(tabIds, "removed");
      for (const gid of groupIds) {
        fileViews.forget(gid);
        searchTabs.forget(gid);
      }
      const homeKey = homeWorkspaceKey(hostId);
      searchTabs.forget(homeKey);
      if (groupIds.length > 0) groups.update((all) => all.filter((g) => !groupIdSet.has(g.id)));
      layouts.update((all) => {
        let changed = false;
        const copy = { ...all };
        for (const gid of [...groupIds, homeKey]) {
          if (gid in copy) { delete copy[gid]; changed = true; }
        }
        return changed ? copy : all;
      });
      if (groupIdSet.has(workspaceKey()) || workspaceKey() === homeKey) {
        const fallback = tabs()[0];
        if (fallback) select(fallback.id);
        else workspaceKey.set("");
      }
    });
  }

  const { addGroup, attachRemoteGroup, applyDaemonGroups, applySessionGroup, ungroup: rawUngroup, closeGroup, detachGroup, placeTab, inSplit, moveTab, combineTabs, togglePin, step, reorder } = groupOperations({
    transport, groups, tabs, expanded, workspaceKey, layouts, activeId, nextSequence: () => ++sequence,
    tab: tabStructural, group, addTab, attachSession, closeTabs, detachTabs, layoutOf, layoutKey, layoutSessions: tilingOps.layoutSessions,
    placeSplit: tilingOps.placeSplit, select, forgetSession: tilingOps.forgetSession, patchGroup,
    nextPane: tilingOps.nextPane, setLayout, forgetFiles: (id: string) => { fileViews.forget(id); searchTabs.forget(id); },
  });
  const { reconcileHostSessions, markHostDisconnected, replaceTabWithNewSession, retryTab } = remoteSyncOperations({
    transport, groups, tabs, layouts, foreground, recent, runtime, activeId, nextSequence: () => ++sequence,
    tab: tabStructural, group, patchTab, applyDaemonGroups, closeCleanExit, select,
  });

  function ungroup(id: string) {
    if (fileViews.groupHasUnsaved(id)) {
      openFiles(id);
      fileViews.close(id, () => rawUngroup(id));
      return;
    }
    rawUngroup(id);
  }

  function snapshotFile(): WorkspaceSnapshot {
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
    });
  }

  // Restoring is not a user selection: keep the saved focus and collapsed groups,
  // and do not acknowledge program status the user has not seen.
  if (initialActiveId) select(initialActiveId, false);
  if (snapshot) {
    // Restoring saved Editor views happens after the initial selection, which
    // otherwise counts as choosing a terminal and closes it.
    fileViews.files.set(savedFiles);
    if (isHomeWorkspaceKey(snapshot.workspaceKey) || group(snapshot.workspaceKey)) workspaceKey.set(snapshot.workspaceKey);
    for (const saved of snapshot.groups) {
      if (saved.collapsed !== group(saved.id)?.collapsed) patchGroup(saved.id, { collapsed: saved.collapsed });
    }
  }
  syncInitialWorkspaceToDaemon(transport, groups(), tabs());

  return {
    settings, session,
    tabs, groups, activeId, activeTab, expanded, sidebarWidth, fontSize, scrollback, cursorStyle, clipboardRead, workspaceKey, snapshot: snapshotFile,
    openLinkEditor, openLinkCommand, linkSchemes, linkUrls, linkPaths, linkRules, linkSettingsJson,
    ...repositories, activeGitView, files: fileViews.files, filesShowing, openFiles, closeFiles, revealFileInGroup, revealDirectoryInGroup,
    searchTabs: searchTabs.tabs, searchShowing, openSearchTab, showSearchTab, closeSearchTab, updateSearchTab,
    openFilesTab: fileViews.openTab, closeFilesTab: fileViews.closeTab, closeFilesPrefix: fileViews.closePrefix, renameFilesPath: fileViews.renamePath, setFilesMode: fileViews.setMode,
    patchFiles: fileViews.patch, filesPreviewModes: fileViews.previewModes, setFilesPreviewMode: fileViews.setPreviewMode, filesUnsaved: fileViews.unsaved, filesDirtyPaths: fileViews.dirtyPaths, filesDirtyByGroup: fileViews.dirtyByGroup, groupHasUnsaved: fileViews.groupHasUnsaved, setGroupDirtyPaths: fileViews.setGroupDirtyPaths, filesLeave: fileViews.leave, releaseFiles: fileViews.release, filesReveal: fileViews.revealFile, filesRevealState: fileViews.reveal, clearFilesReveal: fileViews.clearReveal,
    standaloneEditor: standalone.state, standalonePreviewModes: standalone.previewModes, setStandalonePreviewMode: standalone.setPreviewMode, editorShowing, openEditorFile, showEditor, closeEditor,
    selectStandaloneTab: standalone.selectTab, closeStandaloneTab: standalone.closeTab, setStandaloneTabs: standalone.setTabs,
    standaloneUnsaved: standalone.unsaved, standaloneDirtyPaths: standalone.dirtyPaths, standaloneLeave: standalone.leave, releaseStandaloneEditor: standalone.release,
    standaloneRevealState: standalone.reveal, clearStandaloneReveal: standalone.clearReveal,
    registerEditorTarget, editorActions, requestAppQuit, registerCloseTabGuard, requestCloseTab,
    canvasBlocked, selectGroup, selectUngrouped, openGitView, closeGitView,
    tiling, paneList, inputBlocked, cellWidth, canvasSize, setCanvasSize, paneMinimum, fullGeometry, constrained, projected,
    paneForSession, frameForSession,
    focusPane: tilingOps.focusPane, canSplit: tilingOps.canSplit, splitTerminal: tilingOps.splitTerminal, hidePane: tilingOps.hidePane,
    toggleZoom: tilingOps.toggleZoom, focusDirection: tilingOps.focusDirection, layoutSessions: tilingOps.layoutSessions,
    placeSplit: tilingOps.placeSplit, inSplit, splitTabs: tilingOps.splitTabs, swapTerminal: swapTerminal(tabs, layouts, workspaceKey, group, select),
    resizeSplit: tilingOps.resizeSplit, resizeDirection: tilingOps.resizeDirection, equalizeLayout: tilingOps.equalizeLayout,
    paneDrag: tilingOps.paneDrag, dropLayout: tilingOps.dropLayout, layoutMessage: tilingOps.layoutMessage, resizing: tilingOps.resizing,
    canvasOrigin: tilingOps.canvasOrigin, dropPreview: tilingOps.dropPreview, beginPaneDrag: tilingOps.beginPaneDrag,
    trackPaneDrag: tilingOps.trackPaneDrag, finishPaneDrag: tilingOps.finishPaneDrag, cancelPaneDrag: tilingOps.cancelPaneDrag,
    tab, tabStructural, tabRuntime: runtime.get, group, groupTitle, patchTab, patchGroup, select, addTab, attachSession, closeTab, detachTab, closeCleanExit, closeRemoved, addGroup, attachRemoteGroup, applyDaemonGroups, applySessionGroup,
    reconcileHostSessions, markHostDisconnected, replaceTabWithNewSession, retryTab, purgeHost,
    recentTerminals: () => recent.filter((id) => !!tabStructural(id)),
    ungroup, closeGroup, detachGroup, moveTab, placeTab, combineTabs, togglePin, step, reorder,
  };
}
export type Workspace = ReturnType<typeof createWorkspace>;
