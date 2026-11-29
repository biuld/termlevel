import type { FileLink } from "termlevel/native";
import { normalizeHostId, resolveTabHostId } from "../hosts";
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
 * Open a terminal file or directory link in Termlevel's editor: inside the
 * group's Files view when the path lives under the group directory, or in the
 * host-aware standalone folder-less editor for files outside the group or in
 * ungrouped sessions.
 */
export async function openFileAt(
  store: Workspace,
  files: FilesTransport | undefined,
  sessionId: string,
  link: FileLink,
  explicitHostId?: string,
): Promise<boolean> {
  if (!files) return false;
  const groupId = store.tab(sessionId)?.groupId ?? store.workspaceKey();
  const group = groupId ? store.group(groupId) : undefined;
  const hostId = normalizeHostId(explicitHostId ?? link.hostId ?? resolveTabHostId(sessionId, group));
  if (groupId && group && files.relative) {
    try {
      const relative = await files.relative(group.cwd, link.path);
      if (link.directory) {
        return store.revealDirectoryInGroup(groupId, relative);
      }
      return store.revealFileInGroup(groupId, relative, link.line ?? undefined, link.column ?? undefined);
    } catch {
      // Fall through for out-of-group targets.
    }
  }
  if (link.directory || !files.readAbsolute) return false;
  return store.openEditorFile(link.path, link.line ?? undefined, link.column ?? undefined, hostId);
}
