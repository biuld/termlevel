import { cleanup, Clipboard, computed, effect, signal } from "nsh";
import {
  PortForwards,
  Runtime,
  type PortForwardSnapshot,
  type PortForwardSpec,
} from "termlevel/native";
import type { PortForwardConfig, PortForwardLocalHost, SettingsStore } from "../state";

export interface PortForwardItem {
  id: string;
  hostId: string;
  label: string | null;
  localHost: PortForwardLocalHost;
  localPort: number;
  boundPort: number | null;
  remoteHost: string;
  remotePort: number;
  autoStart: boolean;
  status: "active" | "waiting_host" | "stopped" | "error";
  activeConnections: number;
  totalConnections: number;
  bytesSent: number;
  bytesReceived: number;
  error: string | null;
  errorCode: string | null;
}

export interface AddPortForwardInput {
  label?: string;
  localHost?: PortForwardLocalHost;
  localPort: number;
  remoteHost?: string;
  remotePort: number;
  autoStart?: boolean;
  startNow?: boolean;
}

export interface PortForwardStore {
  snapshots: () => PortForwardSnapshot[];
  forHost: (hostId: string) => PortForwardItem[];
  activeCountForHost: (hostId: string) => number;
  totalActiveCount: () => number;
  addForward: (hostId: string, input: AddPortForwardInput) => { ok: boolean; error?: string };
  toggleForward: (hostId: string, id: string) => { ok: boolean; error?: string };
  setAutoStart: (hostId: string, id: string, autoStart: boolean) => void;
  assignFreePort: (hostId: string, id: string) => { ok: boolean; error?: string };
  removeForward: (hostId: string, id: string) => void;
  openInBrowser: (item: PortForwardItem) => void;
  copyAddress: (item: PortForwardItem) => Promise<void>;
}

function hasNativePortForwards(): boolean {
  try {
    return typeof (PortForwards as unknown as { watchOpen?: unknown })?.watchOpen === "function";
  } catch {
    return false;
  }
}

function toSpec(hostId: string, cfg: PortForwardConfig): PortForwardSpec {
  return {
    id: cfg.id,
    hostId,
    label: cfg.label ?? null,
    localHost: cfg.localHost ?? "127.0.0.1",
    localPort: cfg.localPort,
    remoteHost: cfg.remoteHost || "127.0.0.1",
    remotePort: cfg.remotePort,
    autoStart: cfg.autoStart === true,
  };
}

function normalizeStatus(raw: string | undefined): PortForwardItem["status"] {
  if (raw === "active" || raw === "waiting_host" || raw === "error") return raw;
  return "stopped";
}

function normalizeLocalHost(raw: string | undefined): PortForwardLocalHost {
  if (raw === "::1" || raw === "0.0.0.0") return raw;
  return "127.0.0.1";
}

export function forwardDisplayUrl(item: Pick<PortForwardItem, "localHost" | "localPort" | "boundPort">): string {
  const port = item.boundPort ?? item.localPort;
  const host = item.localHost === "::1" ? "[::1]" : "localhost";
  return `http://${host}:${port}`;
}

export function formatForwardBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function makeForwardId(existing: readonly PortForwardConfig[]): string {
  const used = new Set(existing.map((r) => r.id));
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (!used.has(id)) return id;
  }
  return `pf-${Date.now()}`;
}

/** Reactive client store synchronizing persisted per-host port forwards with Rust `PortForwards`. */
export function createPortForwardStore(preview: boolean, settings: SettingsStore): PortForwardStore {
  const snapshots = signal<PortForwardSnapshot[]>([]);
  const nativeAvailable = !preview && hasNativePortForwards();

  if (nativeAvailable) {
    let closed = false;
    const watchId = PortForwards.watchOpen();
    void (async () => {
      while (!closed) {
        try {
          const next = await PortForwards.watchNext(watchId);
          if (closed) break;
          snapshots.set(next);
        } catch {
          break;
        }
      }
    })();
    cleanup(() => {
      closed = true;
      PortForwards.watchClose(watchId);
    });
  }

  // Keep Rust PortForwardManager synced with persisted host rules (without restarting active listeners).
  const syncedSignatures = new Map<string, string>();
  effect(() => {
    const hosts = settings.hosts();
    if (!nativeAvailable) return;
    const seen = new Set<string>();
    for (const host of hosts) {
      seen.add(host.id);
      const rules = host.portForwards ?? [];
      const sig = JSON.stringify(rules);
      if (syncedSignatures.get(host.id) === sig) continue;
      syncedSignatures.set(host.id, sig);
      try {
        PortForwards.syncHostRules(host.id, rules.map((r) => toSpec(host.id, r)));
      } catch {
        // Ignore transient invalid rules; individual mutations surface errors directly.
      }
    }
    for (const hostId of [...syncedSignatures.keys()]) {
      if (!seen.has(hostId)) syncedSignatures.delete(hostId);
    }
  });

  const snapshotById = computed(() => {
    const map = new Map<string, PortForwardSnapshot>();
    for (const snap of snapshots()) map.set(snap.id, snap);
    return map;
  });

  function updateHostForwards(
    hostId: string,
    updater: (prev: PortForwardConfig[]) => PortForwardConfig[],
  ) {
    settings.hosts.update((hosts) =>
      hosts.map((host) => {
        if (host.id !== hostId) return host;
        const next = updater(host.portForwards ?? []);
        if (next.length === 0) {
          const { portForwards: _removed, ...rest } = host;
          return rest;
        }
        return { ...host, portForwards: next };
      }),
    );
  }

  function forHost(hostId: string): PortForwardItem[] {
    const host = settings.hosts().find((h) => h.id === hostId);
    const persisted = host?.portForwards ?? [];
    const live = snapshotById();
    const out: PortForwardItem[] = [];
    const seen = new Set<string>();
    for (const cfg of persisted) {
      seen.add(cfg.id);
      const snap = live.get(cfg.id);
      out.push({
        id: cfg.id,
        hostId,
        label: cfg.label ?? snap?.label ?? null,
        localHost: normalizeLocalHost(snap?.localHost ?? cfg.localHost),
        localPort: cfg.localPort,
        boundPort: snap?.boundPort ?? null,
        remoteHost: cfg.remoteHost || snap?.remoteHost || "127.0.0.1",
        remotePort: cfg.remotePort,
        autoStart: cfg.autoStart === true,
        status: normalizeStatus(snap?.status),
        activeConnections: snap?.activeConnections ?? 0,
        totalConnections: snap?.totalConnections ?? 0,
        bytesSent: snap?.bytesSent ?? 0,
        bytesReceived: snap?.bytesReceived ?? 0,
        error: snap?.error ?? null,
        errorCode: snap?.errorCode ?? null,
      });
    }
    for (const snap of snapshots()) {
      if (snap.hostId !== hostId || seen.has(snap.id)) continue;
      out.push({
        id: snap.id,
        hostId,
        label: snap.label ?? null,
        localHost: normalizeLocalHost(snap.localHost),
        localPort: snap.localPort,
        boundPort: snap.boundPort ?? null,
        remoteHost: snap.remoteHost,
        remotePort: snap.remotePort,
        autoStart: snap.autoStart,
        status: normalizeStatus(snap.status),
        activeConnections: snap.activeConnections,
        totalConnections: snap.totalConnections,
        bytesSent: snap.bytesSent,
        bytesReceived: snap.bytesReceived,
        error: snap.error ?? null,
        errorCode: snap.errorCode ?? null,
      });
    }
    return out;
  }

  const activeCountByHost = computed(() => {
    const counts = new Map<string, number>();
    for (const snap of snapshots()) {
      if (snap.status === "active") {
        counts.set(snap.hostId, (counts.get(snap.hostId) ?? 0) + 1);
      }
    }
    return counts;
  });

  const totalActiveCount = computed(() =>
    snapshots().filter((snap) => snap.status === "active").length,
  );

  function addForward(hostId: string, input: AddPortForwardInput): { ok: boolean; error?: string } {
    const host = settings.hosts().find((h) => h.id === hostId);
    if (!host) return { ok: false, error: "Remote host not found." };
    if (!Number.isInteger(input.remotePort) || input.remotePort < 1 || input.remotePort > 65535) {
      return { ok: false, error: "Remote port must be between 1 and 65535." };
    }
    if (!Number.isInteger(input.localPort) || input.localPort < 0 || input.localPort > 65535) {
      return { ok: false, error: "Local port must be 0 (auto) or between 1 and 65535." };
    }
    const remoteHost = (input.remoteHost ?? "127.0.0.1").trim() || "127.0.0.1";
    if (/[\s\u0000-\u001f\u007f]/.test(remoteHost)) {
      return { ok: false, error: "Remote host must not contain spaces." };
    }
    const localHost = normalizeLocalHost(input.localHost);
    const label = input.label?.trim() || null;
    const cfg: PortForwardConfig = {
      id: makeForwardId(host.portForwards ?? []),
      ...(label ? { label } : {}),
      ...(localHost !== "127.0.0.1" ? { localHost } : {}),
      localPort: input.localPort,
      remoteHost,
      remotePort: input.remotePort,
      ...(input.autoStart ? { autoStart: true } : {}),
    };
    if (nativeAvailable) {
      try {
        PortForwards.upsert(toSpec(hostId, cfg), input.startNow !== false);
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }
    updateHostForwards(hostId, (prev) => [...prev, cfg]);
    return { ok: true };
  }

  function toggleForward(hostId: string, id: string): { ok: boolean; error?: string } {
    if (!nativeAvailable) return { ok: false, error: "Port forwarding is unavailable in preview mode." };
    const item = forHost(hostId).find((f) => f.id === id);
    if (!item) return { ok: false, error: "Port forward not found." };
    try {
      if (item.status === "active" || item.status === "waiting_host") {
        PortForwards.stop(id);
      } else {
        PortForwards.start(id);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  function setAutoStart(hostId: string, id: string, autoStart: boolean) {
    updateHostForwards(hostId, (prev) =>
      prev.map((cfg) => {
        if (cfg.id !== id) return cfg;
        if (autoStart) return { ...cfg, autoStart: true };
        const { autoStart: _removed, ...rest } = cfg;
        return rest;
      }),
    );
  }

  function assignFreePort(hostId: string, id: string): { ok: boolean; error?: string } {
    const host = settings.hosts().find((h) => h.id === hostId);
    const existing = host?.portForwards?.find((cfg) => cfg.id === id);
    if (!existing) return { ok: false, error: "Port forward not found." };
    const updated: PortForwardConfig = { ...existing, localPort: 0 };
    if (nativeAvailable) {
      try {
        PortForwards.upsert(toSpec(hostId, updated), true);
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }
    updateHostForwards(hostId, (prev) => prev.map((cfg) => (cfg.id === id ? updated : cfg)));
    return { ok: true };
  }

  function removeForward(hostId: string, id: string) {
    if (nativeAvailable) {
      try {
        PortForwards.remove(id);
      } catch {
        // Ignore already removed entries.
      }
    }
    updateHostForwards(hostId, (prev) => prev.filter((cfg) => cfg.id !== id));
  }

  function openInBrowser(item: PortForwardItem) {
    if (preview) return;
    void Runtime.openUrl(forwardDisplayUrl(item));
  }

  async function copyAddress(item: PortForwardItem) {
    await Clipboard.writeText(forwardDisplayUrl(item));
  }

  return {
    snapshots,
    forHost,
    activeCountForHost: (hostId) => activeCountByHost().get(hostId) ?? 0,
    totalActiveCount,
    addForward,
    toggleForward,
    setAutoStart,
    assignFreePort,
    removeForward,
    openInBrowser,
    copyAddress,
  };
}
