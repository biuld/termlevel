import type { FileLink } from "termlevel/native";
import type { Workspace } from "../workspace/state";
import type { FilesTransport } from "./types";

/**
 * Reveal a group-relative path in the group's Files view, expanding its
 * parents and asking the editor to focus a line and column. Returns false when
 * the group is unavailable, a different file has unsaved edits, or the parent
 * expansion exceeds its cap.
 */
export function revealInFiles(
  store: Workspace,
  groupId: string,
  relative: string,
  line?: number,
  column?: number,
): boolean {
  return store.revealFileInGroup(groupId, relative, line, column);
}

/**
 * Open a terminal file link in the group's Files view. Returns false when the
 * group, transport or containment check cannot satisfy the request.
 */
export async function openFileAt(
  store: Workspace,
  files: FilesTransport | undefined,
  sessionId: string,
  link: FileLink,
): Promise<boolean> {
  const groupId = store.tab(sessionId)?.groupId ?? store.workspaceKey();
  if (!groupId) return false;
  const group = store.group(groupId);
  if (!group || !files?.relative) return false;
  let relative: string;
  try {
    relative = await files.relative(group.cwd, link.path);
  } catch {
    return false;
  }
  return store.revealFileInGroup(groupId, relative, link.line ?? undefined, link.column ?? undefined);
}
