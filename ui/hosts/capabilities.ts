/**
 * Frontend host capability descriptors separating local macOS desktop actions
 * from host-side operations supported over local and remote SSH daemons.
 */

import { groupHostId, isRemoteHost, normalizeHostId } from "./identity";

export interface HostCapabilities {
  readonly hostId: string;
  readonly isRemote: boolean;
  /** Whether macOS Finder reveal / `Runtime.openPath` applies to paths on this host. */
  readonly canRevealInFinder: boolean;
  /** Whether local external editors (System default, Zed, custom command) can open files directly. */
  readonly canOpenLocalEditor: boolean;
  /** Whether the local macOS file/folder picker dialog applies to this host. */
  readonly canPickLocalFile: boolean;
}

export function hostCapabilities(hostId?: string | null): HostCapabilities {
  const normalized = normalizeHostId(hostId);
  const remote = isRemoteHost(normalized);
  return {
    hostId: normalized,
    isRemote: remote,
    canRevealInFinder: !remote,
    canOpenLocalEditor: !remote,
    canPickLocalFile: !remote,
  };
}

/** Whether a terminal belonging to `tabHostId` may be placed inside `destinationGroup`.
 * Leaving a group (`destinationGroup` absent/null) is always allowed. */
export function canJoinGroup(
  tabHostId: string,
  destinationGroup?: { hostId?: string } | null,
): boolean {
  if (!destinationGroup) return true;
  return normalizeHostId(tabHostId) === groupHostId(destinationGroup);
}

/** Whether two terminals on `hostA` and `hostB` may be combined into a new group. */
export function canCombineHosts(hostA: string, hostB: string): boolean {
  return normalizeHostId(hostA) === normalizeHostId(hostB);
}
