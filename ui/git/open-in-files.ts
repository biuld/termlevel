import { Runtime } from "termlevel/native";
import { groupHostId } from "../hosts";
import { groupFilePath } from "../shared/format";
import type { Workspace } from "../workspace/state";

/** Open a repository change in the group's Files view. False when the path is outside that directory. */
export function openChangeInFiles(store: Workspace, gitPath: string, repoRoot: string | null | undefined): boolean {
  const id = store.workspaceKey();
  const group = store.group(id);
  if (!group || !repoRoot) return false;
  const relative = groupFilePath(repoRoot, group.cwd, gitPath, Runtime.home());
  if (!relative) return false;
  store.revealFileInGroup(id, relative);
  return true;
}

/**
 * Open a repository file in the group's Files view when it lives inside the
 * group directory, or in the standalone folder-less editor otherwise.
 */
export function openRepoFileInFiles(store: Workspace, gitPath: string, repoRoot: string | null | undefined): boolean {
  if (openChangeInFiles(store, gitPath, repoRoot)) return true;
  if (!repoRoot || !gitPath) return false;
  const cleanRoot = repoRoot.replace(/[\\/]+$/, "");
  const cleanPath = gitPath.replace(/^[\\/]+/, "");
  if (!cleanRoot || !cleanPath) return false;
  const hostId = groupHostId(store.group(store.workspaceKey()));
  return store.openEditorFile(`${cleanRoot}/${cleanPath}`, undefined, undefined, hostId);
}
