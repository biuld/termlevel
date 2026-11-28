import { Storage } from "nsh";
import { parseSnapshot, type WorkspaceSnapshot } from "../workspace/workspace-snapshot";
import {
  migrateLegacySettings,
  parseSettingsSnapshot,
  type SettingsSnapshot,
} from "./settings-schema";

/** Persisted global application settings key. */
export const SETTINGS_STORAGE_KEY = "settings";
/** Persisted workspace structure key (groups, tabs, splits, open file views). */
export const WORKSPACE_STORAGE_KEY = "workspace";

export interface PersistedAppState {
  settings: SettingsSnapshot | null;
  workspace: WorkspaceSnapshot | null;
}

/**
 * Loads global settings and workspace structure in parallel. When `Storage["settings"]`
 * is absent (first launch after upgrade), migrates settings fields from the legacy
 * `Storage["workspace"]` document seamlessly.
 */
export async function loadPersistedState(): Promise<PersistedAppState> {
  let rawSettings: string | null = null;
  let rawWorkspace: string | null = null;
  try {
    [rawSettings, rawWorkspace] = await Promise.all([
      Storage.getItem(SETTINGS_STORAGE_KEY),
      Storage.getItem(WORKSPACE_STORAGE_KEY),
    ]);
  } catch {
    return { settings: null, workspace: null };
  }
  const workspace = rawWorkspace === null ? null : parseSnapshot(rawWorkspace);
  const settings = (rawSettings === null ? null : parseSettingsSnapshot(rawSettings))
    ?? (rawWorkspace === null ? null : migrateLegacySettings(rawWorkspace));
  return { settings, workspace };
}

export async function writeSettingsSnapshot(serialized: string): Promise<void> {
  try {
    await Storage.setItem(SETTINGS_STORAGE_KEY, serialized);
  } catch {
    // Persistence is best effort; the in-memory settings store keeps working.
  }
}

export async function writeWorkspaceSnapshot(serialized: string): Promise<void> {
  try {
    await Storage.setItem(WORKSPACE_STORAGE_KEY, serialized);
  } catch {
    // Persistence is best effort; the in-memory workspace keeps working.
  }
}
