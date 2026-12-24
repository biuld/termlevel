/**
 * Host-aware home directory lookup. Local hosts return `Runtime.home()`; remote
 * hosts return the daemon-reported `homeDir` cached in `Hosts` and never fall
 * back to the local macOS home path.
 */

import { Hosts, Runtime } from "termlevel/native";
import { isRemoteHost, normalizeHostId } from "./identity";

export function hostHomeDir(hostId?: string | null): string | undefined {
  const normalized = normalizeHostId(hostId);
  if (!isRemoteHost(normalized)) {
    try {
      const localHome = Runtime.home();
      return typeof localHome === "string" && localHome.trim() ? localHome.trim() : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const fn = (Hosts as unknown as { homeDir?: (id?: string | null) => string | null | undefined }).homeDir;
    if (typeof fn === "function") {
      const remoteHome = fn(normalized);
      if (typeof remoteHome === "string" && remoteHome.trim()) return remoteHome.trim();
    }
  } catch {
    // Ignore mocked or unavailable native Hosts bindings in headless fixtures.
  }
  return undefined;
}
