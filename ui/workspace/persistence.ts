import { Storage } from "nsh";
import { WORKSPACE_STORAGE_KEY, writeWorkspaceSnapshot } from "../state";
import { parseSnapshot, type WorkspaceSnapshot } from "./workspace-snapshot";

export { WORKSPACE_STORAGE_KEY, writeWorkspaceSnapshot };

export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot | null> {
  try {
    const raw = await Storage.getItem(WORKSPACE_STORAGE_KEY);
    return raw === null ? null : parseSnapshot(raw);
  } catch {
    return null;
  }
}
