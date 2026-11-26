import { Runtime } from "termlevel/native";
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
