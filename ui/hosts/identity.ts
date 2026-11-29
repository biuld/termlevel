/**
 * Single source of truth for host identity, host-qualified IDs (`<hostId>::<raw>`),
 * and resolving the owning host of tabs, groups, and notices across TSX.
 */

export const LOCAL_HOST_ID = "local";

/** Normalizes an optional host ID to `"local"` or a trimmed remote host ID. */
export function normalizeHostId(hostId?: string | null): string {
  const trimmed = hostId?.trim();
  return trimmed && trimmed !== LOCAL_HOST_ID ? trimmed : LOCAL_HOST_ID;
}

/** Returns true when `hostId` identifies a remote host rather than `"local"`. */
export function isRemoteHost(hostId?: string | null): boolean {
  return normalizeHostId(hostId) !== LOCAL_HOST_ID;
}

/** Returns the trimmed remote host ID, or `undefined` when local. */
export function remoteHostId(hostId?: string | null): string | undefined {
  const normalized = normalizeHostId(hostId);
  return normalized === LOCAL_HOST_ID ? undefined : normalized;
}

/**
 * Qualifies a host-scoped identifier (`sessionId`, notice ID, standalone file path)
 * as `<hostId>::<raw>` for remote hosts while keeping local identifiers bare.
 */
export function qualifyHostKey(hostId: string | null | undefined, raw: string): string {
  const remote = remoteHostId(hostId);
  return remote ? `${remote}::${raw}` : raw;
}

/** Splits a host-qualified identifier back into `{ hostId, raw }`. */
export function splitHostKey(key: string): { hostId: string; raw: string } {
  const sep = key.indexOf("::");
  if (sep > 0 && sep + 2 < key.length) {
    const hostId = key.slice(0, sep).trim();
    if (hostId && hostId !== LOCAL_HOST_ID) {
      return { hostId, raw: key.slice(sep + 2) };
    }
  }
  return { hostId: LOCAL_HOST_ID, raw: key };
}

/** Extracts the owning host ID of a group (`"local"` when unset or `"local"`). */
export function groupHostId(group?: { hostId?: string }): string {
  return normalizeHostId(group?.hostId);
}

/** Extracts the owning host ID from a session ID (`<hostId>::<raw>` or `"local"`). */
export function sessionHostId(sessionId: string): string {
  return splitHostKey(sessionId).hostId;
}

/**
 * Resolves the authoritative owning host ID of a terminal tab, checking the
 * qualified session ID first and falling back to its group's `hostId`.
 */
export function resolveTabHostId(tabId: string, group?: { hostId?: string }): string {
  const fromId = sessionHostId(tabId);
  return fromId !== LOCAL_HOST_ID ? fromId : groupHostId(group);
}

export function isRemoteGroup(group?: { hostId?: string }): boolean {
  return isRemoteHost(group?.hostId);
}

export function isRemoteSession(sessionId: string, group?: { hostId?: string }): boolean {
  return isRemoteHost(resolveTabHostId(sessionId, group));
}
