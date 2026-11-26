import { SNAPSHOT_VERSION, type GitView, type SnapshotPreferences, type WorkspaceSnapshot } from "../workspace-snapshot";
import type { RepositoryPreferences } from "../repository-preferences";
import type { TilingState } from "../tiling";
import type { FilesState } from "./files";
import type { Tab, TabGroup } from "./types";

/** Builds the serializable workspace snapshot. Transient session state and bells stay out. */
export function buildWorkspaceSnapshot(input: {
  groups: TabGroup[];
  tabs: Tab[];
  layouts: Record<string, TilingState>;
  activeTabId: string | null;
  workspaceKey: string;
  repositoryPreferences: RepositoryPreferences;
  gitViews: Record<string, { open: GitView[]; selected: GitView | null }>;
  files: Record<string, FilesState>;
  expanded: boolean;
  sidebarWidth: number;
  fontSize: number;
  scrollback: number;
  linkFields: Partial<WorkspaceSnapshot>;
  preferences: SnapshotPreferences;
}): WorkspaceSnapshot {
  const validGroups = new Set(input.groups.map((g) => g.id));
  const open: Record<string, TilingState> = {};
  for (const [key, state] of Object.entries(input.layouts)) {
    if (state.root) open[key] = { root: state.root, focusedPaneId: state.focusedPaneId, zoomed: state.zoomed };
  }
  return {
    version: SNAPSHOT_VERSION,
    groups: input.groups.map(({ id, title, cwd, color, collapsed }) => ({ id, title, cwd, color, collapsed })),
    tabs: input.tabs.map(({ id, title, cwd, liveCwd, groupId, pinned, customTitle }) => ({
      id, title, cwd: liveCwd ?? cwd, groupId, pinned, customTitle: !!customTitle,
    })),
    layouts: open,
    activeTabId: input.activeTabId,
    workspaceKey: input.workspaceKey,
    dashboards: [],
    gitRepositories: Object.fromEntries(Object.entries(input.repositoryPreferences).filter(([id]) => validGroups.has(id))),
    gitViews: Object.fromEntries(Object.entries(input.gitViews).filter(([id]) => validGroups.has(id))),
    files: Object.fromEntries(Object.entries(input.files).filter(([id]) => validGroups.has(id))),
    expanded: input.expanded,
    sidebarWidth: input.sidebarWidth,
    fontSize: input.fontSize,
    scrollback: input.scrollback,
    ...input.linkFields,
    ...input.preferences,
  };
}
