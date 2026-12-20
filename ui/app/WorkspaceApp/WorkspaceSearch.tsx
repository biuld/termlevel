import { OutputSearch } from "termlevel/native";
import { createNativeFileTransport, nativeFileTransport } from "../../files/native-files";
import { revealDirectoryInFiles, revealInFiles } from "../../files/open-at";
import type { FilesTransport } from "../../files/types";
import { createNativeSearch, createSearchPreviewTransport, nativeSearch } from "../../search/native-search";
import { SearchPanel } from "../../search/SearchPanel";
import { SearchWorkspace } from "../../search/SearchWorkspace";
import type {
  OutputTransport, RecentFileHit, SearchActionItem, SearchDirectoryScope, SearchHandoffState,
  SearchHistoryStore, SearchHostOption, SearchPreviewTransport, SearchTransport, TerminalHit,
} from "../../search/types";
import { pathBasename } from "../../shared/format";
import { hostIconName, LOCAL_HOST_ICON, resolveHostIconId } from "../../shared/host-icons";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { HostStatusMonitor } from "../../workspace/Sidebar";
import type { Workspace } from "../../workspace/state";
import { homeWorkspaceHostId } from "../../hosts";
import { groupHostId, sessionHostId } from "../../workspace/state";

function trimTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

function relativePrefix(groupRoot: string, subRoot: string): string {
  const g = trimTrailingSlash(groupRoot);
  const s = trimTrailingSlash(subRoot);
  if (g === s) return "";
  const prefix = g === "/" ? "/" : `${g}/`;
  if (s.startsWith(prefix)) return s.slice(prefix.length);
  return "";
}

function joinRelative(prefix: string, path: string): string {
  const clean = path.replace(/^\/+/, "");
  return prefix ? `${prefix}/${clean}` : clean;
}

function buildBindings(props: {
  store: Workspace;
  preview: boolean;
  search?: SearchTransport;
  files?: FilesTransport;
  hostMonitor?: HostStatusMonitor;
  report: (title: string, message: string) => void;
  close?: () => void;
}) {
  const { store } = props;
  const searchCache = new Map<string, SearchTransport>();
  const previewCache = new Map<string, SearchPreviewTransport>();
  const outputCache = new Map<string, OutputTransport>();

  const hostLabelForId = (hostId?: string): string | undefined => {
    if (!hostId || hostId === "local") return undefined;
    return props.hostMonitor?.rowById(hostId)?.label
      ?? store.settings.hosts().find((host) => host.id === hostId)?.label
      ?? hostId;
  };

  const tabHostId = (tabId: string, groupId: string | null): string => {
    const fromId = sessionHostId(tabId);
    if (fromId !== "local") return fromId;
    return groupId ? groupHostId(store.group(groupId)) : "local";
  };

  const hosts = (): SearchHostOption[] => {
    const monitored = props.hostMonitor?.rows();
    if (monitored && monitored.length > 0) {
      return monitored.map((row) => ({
        id: row.id,
        label: row.label,
        isLocal: row.kind === "local",
        state: row.state,
        daemonStale: row.daemonStale,
        icon: row.icon,
        target: row.target,
      }));
    }
    const configured = store.settings.hosts();
    return [
      { id: "local", label: "This Mac", isLocal: true, state: "connected", icon: LOCAL_HOST_ICON },
      ...configured.map((host) => ({
        id: host.id,
        label: host.label,
        isLocal: false,
        state: "connected" as const,
        icon: hostIconName(resolveHostIconId(host, configured)),
        target: host.target,
      })),
    ];
  };

  const initialHostId = (): string => {
    const key = store.workspaceKey();
    const homeHost = homeWorkspaceHostId(key);
    if (homeHost) return homeHost;
    return groupHostId(store.group(key));
  };

  const describeTerminal = (id: string): TerminalHit | undefined => {
    const tab = store.tabStructural(id);
    if (!tab) return;
    const hid = tabHostId(id, tab.groupId);
    const groupObj = tab.groupId ? store.group(tab.groupId) : undefined;
    return {
      id,
      title: tab.title,
      group: store.groupTitle(tab.groupId),
      cwd: tab.liveCwd ?? tab.cwd,
      host: hostLabelForId(hid),
      hostId: hid,
      groupColor: tab.groupId ? groupObj?.color ?? "purple" : undefined,
      pinned: tab.pinned,
    };
  };

  const terminalStatus = (id: string) => store.tabRuntime(id).status;

  // Freeze terminal scan order for stable output and list navigation.
  const allSessionIds = () => [...new Set([...store.recentTerminals(), ...store.tabs().map((tab) => tab.id)])];

  const sessionIdsForHost = (hostId: string) =>
    allSessionIds().filter((id) => {
      const tab = store.tabStructural(id);
      return tab ? tabHostId(id, tab.groupId) === hostId : false;
    });

  const searchTerminalsForHost = (hostId: string, query: string): TerminalHit[] => {
    const needle = query.trim().toLowerCase();
    const hits = sessionIdsForHost(hostId).flatMap((id) => describeTerminal(id) ?? []);
    if (!needle) return hits.slice(0, 8);
    return hits
      .filter((hit) => [hit.title, hit.cwd, hit.group, hit.host ?? ""].some((field) => field.toLowerCase().includes(needle)))
      .sort((a, b) => Number(b.title.toLowerCase() === needle) - Number(a.title.toLowerCase() === needle))
      .slice(0, 20);
  };

  const dirScopesForHost = (hostId: string): SearchDirectoryScope[] => {
    const scopes: SearchDirectoryScope[] = [];
    const hostGroups = store.groups().filter((g) => groupHostId(g) === hostId);
    const currentKey = store.workspaceKey();
    hostGroups.sort((a, b) => Number(b.id === currentKey) - Number(a.id === currentKey));

    const primary = hostGroups[0];
    if (primary) {
      scopes.push({
        id: `group:${primary.id}`,
        kind: "group",
        label: store.groupTitle(primary.id),
        detail: "Group root",
        root: primary.cwd,
        groupId: primary.id,
      });

      const primaryRoot = trimTrailingSlash(primary.cwd);
      const primaryPrefix = primaryRoot === "/" ? "/" : `${primaryRoot}/`;
      const repoRoot = store.repositoryPreference(primary.id).selectedRoot ?? undefined;
      if (repoRoot && trimTrailingSlash(repoRoot) !== primaryRoot && trimTrailingSlash(repoRoot).startsWith(primaryPrefix)) {
        scopes.push({
          id: `repo:${primary.id}:${repoRoot}`,
          kind: "repo",
          label: `Repo: ${pathBasename(repoRoot)}`,
          detail: relativePrefix(primary.cwd, repoRoot),
          root: repoRoot,
          groupId: primary.id,
        });
      }

      const activeTab = store.activeTab();
      const activeCwd = activeTab && activeTab.groupId === primary.id
        ? (activeTab.liveCwd ?? activeTab.cwd)
        : undefined;
      if (activeCwd) {
        const cleanCwd = trimTrailingSlash(activeCwd);
        if (cleanCwd !== primaryRoot && cleanCwd !== trimTrailingSlash(repoRoot ?? "") && cleanCwd.startsWith(primaryPrefix)) {
          scopes.push({
            id: `cwd:${primary.id}:${cleanCwd}`,
            kind: "terminal-cwd",
            label: `Dir: ${pathBasename(cleanCwd)}`,
            detail: relativePrefix(primary.cwd, cleanCwd),
            root: cleanCwd,
            groupId: primary.id,
          });
        }
      }

      for (const other of hostGroups.slice(1)) {
        scopes.push({
          id: `group:${other.id}`,
          kind: "group",
          label: store.groupTitle(other.id),
          detail: "Group root",
          root: other.cwd,
          groupId: other.id,
        });
      }
    }
    return scopes;
  };

  const recentFilesForScope = (_hostId: string, scope: SearchDirectoryScope | undefined): RecentFileHit[] => {
    const groupId = scope?.groupId;
    if (!groupId) return [];
    const view = store.files()[groupId];
    if (!view || view.openTabs.length === 0) return [];
    const ordered = view.selected && view.openTabs.includes(view.selected)
      ? [view.selected, ...view.openTabs.filter((p) => p !== view.selected)]
      : [...view.openTabs];
    const group = store.group(groupId);
    const prefix = group && scope?.root ? relativePrefix(group.cwd, scope.root) : "";
    const out: RecentFileHit[] = [];
    for (const rawPath of ordered) {
      if (!prefix) {
        out.push({ path: rawPath, groupId });
      } else if (rawPath.startsWith(`${prefix}/`)) {
        out.push({ path: rawPath.slice(prefix.length + 1), groupId });
      }
      if (out.length >= 24) break;
    }
    return out;
  };

  const transportForHost = (hostId: string): SearchTransport | undefined => {
    if (props.search) return props.search;
    if (props.preview) return undefined;
    if (!hostId || hostId === "local") return nativeSearch;
    let cached = searchCache.get(hostId);
    if (!cached) {
      cached = createNativeSearch(hostId);
      searchCache.set(hostId, cached);
    }
    return cached;
  };

  const previewForHost = (hostId: string): SearchPreviewTransport | undefined => {
    let cached = previewCache.get(hostId);
    if (cached) return cached;
    let filesTransport = props.files;
    if (filesTransport === nativeFileTransport && hostId && hostId !== "local") {
      filesTransport = createNativeFileTransport(hostId);
    }
    if (!filesTransport) return undefined;
    cached = createSearchPreviewTransport(filesTransport);
    previewCache.set(hostId, cached);
    return cached;
  };

  const outputForHost = (hostId: string): OutputTransport | undefined => {
    if (props.preview) return undefined;
    const key = hostId || "local";
    let cached = outputCache.get(key);
    if (cached) return cached;
    const cancelHostFn = (OutputSearch as unknown as { cancelHost?: (hid: string | null) => void }).cancelHost;
    cached = {
      query: (query) => {
        const ids = sessionIdsForHost(key);
        if (ids.length === 0) return Promise.resolve({ matches: [], partial: false });
        return OutputSearch.query(ids, query);
      },
      cancel: () => {
        if (typeof cancelHostFn === "function") cancelHostFn(key === "local" ? null : key);
        else OutputSearch.cancel();
      },
      open: async (hit) => {
        if (!store.tabStructural(hit.sessionId)) throw new Error("This terminal is closed.");
        await OutputSearch.reveal(hit.sessionId, hit.id);
      },
    };
    outputCache.set(key, cached);
    return cached;
  };

  const onOpenTerminal = (id: string) => {
    if (!store.tabStructural(id)) return;
    store.select(id);
    props.close?.();
  };

  const onOpenFile = (_hostId: string, scope: SearchDirectoryScope | undefined, path: string, line: number, column: number) => {
    const groupId = scope?.groupId;
    const group = groupId ? store.group(groupId) : undefined;
    if (!groupId || !group) {
      props.report("Could not open search result", "Select a group to open files in Editor.");
      return;
    }
    const prefix = scope?.root ? relativePrefix(group.cwd, scope.root) : "";
    const rel = joinRelative(prefix, path);
    if (revealInFiles(store, groupId, rel, line, column)) {
      props.close?.();
      return;
    }
    props.report("Could not open search result", `Unable to open ${rel || path} in Editor.`);
  };

  const onOpenDir = (_hostId: string, scope: SearchDirectoryScope | undefined, path: string) => {
    const groupId = scope?.groupId;
    const group = groupId ? store.group(groupId) : undefined;
    if (!groupId || !group) {
      props.report("Could not reveal folder", "Select a group to reveal folders in Editor.");
      return;
    }
    const prefix = scope?.root ? relativePrefix(group.cwd, scope.root) : "";
    const rel = joinRelative(prefix, path);
    if (revealDirectoryInFiles(store, groupId, rel)) {
      props.close?.();
      return;
    }
    props.report("Could not reveal folder", `Unable to reveal ${rel || path} in Editor.`);
  };

  const onConnectHost = (hostId: string) => {
    void props.hostMonitor?.connectHostById(hostId);
  };

  return {
    hosts,
    initialHostId,
    describeTerminal,
    terminalStatus,
    searchTerminalsForHost,
    dirScopesForHost,
    recentFilesForScope,
    transportForHost,
    previewForHost,
    outputForHost,
    onOpenTerminal,
    onOpenFile,
    onOpenDir,
    onConnectHost,
  };
}

export function WorkspaceSearch(props: {
  store: Workspace;
  preview: boolean;
  files?: SearchTransport;
  filesTransport?: FilesTransport;
  hostMonitor?: HostStatusMonitor;
  windowHeight: number;
  windowWidth: number;
  indicator: WorkingIndicatorKind;
  searchActions?: () => readonly SearchActionItem[];
  searchHistory?: SearchHistoryStore;
  close: () => void;
  report: (title: string, message: string) => void;
}) {
  const bindings = buildBindings({
    store: props.store,
    preview: props.preview,
    search: props.files,
    files: props.filesTransport,
    hostMonitor: props.hostMonitor,
    report: props.report,
    close: props.close,
  });

  const handleOpenInTab = (handoff: SearchHandoffState, targetGroupId?: string) => {
    const anchorKey = targetGroupId ?? props.store.workspaceKey();
    props.close();
    props.store.openSearchTab(anchorKey, handoff);
  };

  return <SearchPanel
    hosts={bindings.hosts()}
    initialHostId={bindings.initialHostId()}
    dirScopesForHost={bindings.dirScopesForHost}
    recentFilesForScope={bindings.recentFilesForScope}
    transportForHost={bindings.transportForHost}
    previewForHost={bindings.previewForHost}
    outputForHost={bindings.outputForHost}
    searchTerminalsForHost={bindings.searchTerminalsForHost}
    describeTerminal={bindings.describeTerminal}
    terminalStatus={bindings.terminalStatus}
    actions={props.searchActions}
    history={props.searchHistory}
    windowHeight={props.windowHeight}
    windowWidth={props.windowWidth}
    indicator={props.indicator}
    onConnectHost={bindings.onConnectHost}
    openTerminal={bindings.onOpenTerminal}
    onOpenFile={bindings.onOpenFile}
    onOpenDir={bindings.onOpenDir}
    onOpenInTab={handleOpenInTab}
    close={props.close} />;
}

/** Tab-level Search workbench mounted inside the main workspace canvas. */
export function WorkspaceSearchTab(props: {
  store: Workspace;
  groupKey: string;
  preview: boolean;
  search?: SearchTransport;
  files?: FilesTransport;
  hostMonitor?: HostStatusMonitor;
  indicator: WorkingIndicatorKind;
  searchActions?: () => readonly SearchActionItem[];
  searchHistory?: SearchHistoryStore;
  keysActive?: () => boolean;
  report: (title: string, message: string) => void;
}) {
  const bindings = buildBindings({
    store: props.store,
    preview: props.preview,
    search: props.search,
    files: props.files,
    hostMonitor: props.hostMonitor,
    report: props.report,
  });
  const tabState = () => props.store.searchTabs()[props.groupKey];

  return <SearchWorkspace
    mode="tab"
    hosts={bindings.hosts()}
    initialHostId={tabState()?.handoff?.hostId ?? bindings.initialHostId()}
    initialState={tabState()?.handoff ?? null}
    dirScopesForHost={bindings.dirScopesForHost}
    recentFilesForScope={bindings.recentFilesForScope}
    transportForHost={bindings.transportForHost}
    previewForHost={bindings.previewForHost}
    outputForHost={bindings.outputForHost}
    searchTerminals={bindings.searchTerminalsForHost}
    describeTerminal={bindings.describeTerminal}
    terminalStatus={bindings.terminalStatus}
    actions={props.searchActions}
    history={props.searchHistory}
    keysActive={props.keysActive}
    indicator={props.indicator}
    onConnectHost={bindings.onConnectHost}
    onOpenTerminal={bindings.onOpenTerminal}
    onOpenFile={bindings.onOpenFile}
    onOpenDir={bindings.onOpenDir}
    onStateChange={(handoff) => props.store.updateSearchTab(props.groupKey, handoff)}
    onClose={() => props.store.closeSearchTab(props.groupKey)} />;
}
