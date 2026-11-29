import { SNAPSHOT_VERSION, type WorkspaceSnapshot } from "../workspace-snapshot";
import type { RepositoryPreferences } from "../repository-preferences";
import type { TilingState } from "../tiling";
import type { FilesState } from "./files";
import type { Tab, TabGroup } from "./types";

/**
 * Builds the serializable workspace structure snapshot. Global application
 * settings persist separately under `Storage["settings"]`; transient session
 * state and bells stay out of Storage altogether.
 */
export function buildWorkspaceSnapshot(input: {
  groups: TabGroup[];
  tabs: Tab[];
  layouts: Record<string, TilingState>;
  activeTabId: string | null;
  workspaceKey: string;
  repositoryPreferences: RepositoryPreferences;
  files: Record<string, FilesState>;
  expanded: boolean;
  sidebarWidth: number;
}): WorkspaceSnapshot {
  const validGroups = new Set(input.groups.map((g) => g.id));
  const open: Record<string, TilingState> = {};
  for (const [key, state] of Object.entries(input.layouts)) {
    if (state.root) open[key] = { root: state.root, focusedPaneId: state.focusedPaneId, zoomed: state.zoomed };
  }
  return {
    version: SNAPSHOT_VERSION,
    groups: input.groups.map(({ id, title, cwd, color, collapsed, hostId, remoteGroupId }) => ({
      id, title, cwd, color, collapsed,
      ...(hostId && hostId !== "local" ? { hostId } : {}),
      ...(remoteGroupId ? { remoteGroupId } : {}),
    })),
    tabs: input.tabs.map(({ id, title, cwd, liveCwd, groupId, pinned, customTitle }) => ({
      id, title, cwd: liveCwd ?? cwd, groupId, pinned, customTitle: !!customTitle,
    })),
    layouts: open,
    activeTabId: input.activeTabId,
    workspaceKey: input.workspaceKey,
    dashboards: [],
    gitRepositories: Object.fromEntries(Object.entries(input.repositoryPreferences).filter(([id]) => validGroups.has(id))),
    gitViews: {},
    files: Object.fromEntries(Object.entries(input.files).filter(([id]) => validGroups.has(id))),
    expanded: input.expanded,
    sidebarWidth: input.sidebarWidth,
  };
}
