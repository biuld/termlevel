import { groupHostId, homeWorkspaceHostId, hostHomeDir } from "../hosts";
import { groupFilePath } from "../shared/format";
import type { Workspace } from "../workspace/state";

/** Open a repository change in the group's Files view. False when the path is outside that directory. */
export function openChangeInFiles(
  store: Workspace,
  gitPath: string,
  repoRoot: string | null | undefined,
  line?: number,
  explicitGroupId?: string,
): boolean {
  const id = explicitGroupId ?? store.workspaceKey();
  const group = store.group(id);
  if (!group || !repoRoot) return false;
  const relative = groupFilePath(repoRoot, group.cwd, gitPath, hostHomeDir(groupHostId(group)));
  if (!relative) return false;
  return store.revealFileInGroup(id, relative, line);
}

/**
 * Open a repository file in the group's Files view when it lives inside the
 * group directory, or in the standalone folder-less editor otherwise.
 */
export function openRepoFileInFiles(
  store: Workspace,
  gitPath: string,
  repoRoot: string | null | undefined,
  line?: number,
  explicitGroupId?: string,
): boolean {
  if (openChangeInFiles(store, gitPath, repoRoot, line, explicitGroupId)) return true;
  if (!repoRoot || !gitPath) return false;
  const cleanRoot = repoRoot.replace(/[\\/]+$/, "");
  const cleanPath = gitPath.replace(/^[\\/]+/, "");
  if (!cleanRoot || !cleanPath) return false;
  const key = explicitGroupId ?? store.workspaceKey();
  const hostId = homeWorkspaceHostId(key) ?? groupHostId(store.group(key));
  return store.openEditorFile(`${cleanRoot}/${cleanPath}`, line, undefined, hostId);
}
