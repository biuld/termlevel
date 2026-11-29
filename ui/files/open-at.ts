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

/** Reveal and expand a group-relative directory in the group's Files tree. */
export function revealDirectoryInFiles(
  store: Workspace,
  groupId: string,
  relative: string,
): boolean {
  return store.revealDirectoryInGroup(groupId, relative);
}

/**
 * Open a terminal file link in Termlevel's editor: inside the group's Files
 * view when the path lives under the group directory, or in the standalone
 * folder-less editor for any other path or ungrouped session.
 */
export async function openFileAt(
  store: Workspace,
  files: FilesTransport | undefined,
  sessionId: string,
  link: FileLink,
): Promise<boolean> {
  if (!files) return false;
  const groupId = store.tab(sessionId)?.groupId ?? store.workspaceKey();
  const group = groupId ? store.group(groupId) : undefined;
  if (groupId && group && files.relative) {
    try {
      const relative = await files.relative(group.cwd, link.path);
      return store.revealFileInGroup(groupId, relative, link.line ?? undefined, link.column ?? undefined);
    } catch {
      // Fall through to the folder-less standalone editor.
    }
  }
  if (!files.readAbsolute) return false;
  return store.openEditorFile(link.path, link.line ?? undefined, link.column ?? undefined);
}
