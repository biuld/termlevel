import { Hosts, type HostSpec, type HostStatusInfo } from "termlevel/native";
import { isValidHostId, isValidRelayUrl, isValidRemoteHostId, type RemoteHostConfig } from "../../state";

export const PAIR_TICKET_PREFIX = "termlevel:v1:";
const PAIR_TOKEN_RE = /^[0-9a-fA-F]{32,128}$/;

export interface ParsedRemoteHostInput {
  hostId: string;
  relayUrl: string | null;
  directAddrs: string[];
  pairToken: string | null;
  label: string | null;
  fromTicket: boolean;
  error?: string;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function decodeBase64UrlToUtf8(encoded: string): string | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    const ch = encoded[i];
    if (ch === "=") break;
    const idx = B64_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  // Decode UTF-8 bytes without relying on TextDecoder availability in QuickJS.
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
    } else {
      return null;
    }
  }
  return out;
}

/**
 * Parses either a single-line `termlevel:v1:<base64url>` pairing ticket
 * or a bare 64-character hex Host ID.
 */
export function parseRemoteHostInput(raw: string): ParsedRemoteHostInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      hostId: "",
      relayUrl: null,
      directAddrs: [],
      pairToken: null,
      label: null,
      fromTicket: false,
      error: "Paste a `termlevel:v1:…` pairing ticket or a 64-character Host ID.",
    };
  }
  if (trimmed.startsWith(PAIR_TICKET_PREFIX)) {
    const body = trimmed.slice(PAIR_TICKET_PREFIX.length);
    if (!body || body.length > 2048) {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Invalid pairing ticket length.",
      };
    }
    const jsonText = decodeBase64UrlToUtf8(body);
    if (!jsonText) {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Could not decode pairing ticket.",
      };
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not object");
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Malformed pairing ticket payload.",
      };
    }
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!isValidRemoteHostId(id)) {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Pairing ticket contains an invalid Host ID.",
      };
    }
    const rawRelay = typeof payload.relay === "string" ? payload.relay.trim() : "";
    if (rawRelay && !isValidRelayUrl(rawRelay)) {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Pairing ticket contains an invalid relay URL.",
      };
    }
    const directAddrs: string[] = [];
    if (Array.isArray(payload.addrs)) {
      for (const item of payload.addrs) {
        if (typeof item === "string" && item.trim().length > 0 && directAddrs.length < 8) {
          directAddrs.push(item.trim());
        }
      }
    }
    const rawToken = typeof payload.token === "string" ? payload.token.trim() : "";
    if (rawToken && !PAIR_TOKEN_RE.test(rawToken)) {
      return {
        hostId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Pairing ticket contains an invalid pairing token.",
      };
    }
    const rawLabel = typeof payload.label === "string" ? payload.label.trim() : "";
    return {
      hostId: id.toLowerCase(),
      relayUrl: rawRelay || null,
      directAddrs,
      pairToken: rawToken ? rawToken.toLowerCase() : null,
      label: rawLabel && rawLabel.length <= 80 ? rawLabel : null,
      fromTicket: true,
    };
  }
  if (!isValidRemoteHostId(trimmed)) {
    return {
      hostId: "",
      relayUrl: null,
      directAddrs: [],
      pairToken: null,
      label: null,
      fromTicket: false,
      error: "Enter a `termlevel:v1:…` pairing ticket or a 64-character hex Host ID.",
    };
  }
  return {
    hostId: trimmed.toLowerCase(),
    relayUrl: null,
    directAddrs: [],
    pairToken: null,
    label: null,
    fromTicket: false,
  };
}

export function makeHostId(seed: string, existing: readonly RemoteHostConfig[]): string {
  const used = new Set(["local", ...existing.map((item) => item.id)]);
  const slug = seed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "host";
  if (!used.has(slug) && isValidHostId(slug)) return slug;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${slug}-${n}`;
    if (!used.has(candidate) && isValidHostId(candidate)) return candidate;
  }
  return `host-${Date.now()}`;
}

export function toHostSpec(
  host: RemoteHostConfig,
  pairToken?: string | null,
  directAddrs?: string[] | null,
): HostSpec {
  return {
    id: host.id,
    label: host.label,
    kind: host.kind,
    target: host.target,
    relayUrl: host.relayUrl ?? null,
    directAddrs: directAddrs && directAddrs.length > 0 ? directAddrs : null,
    pairToken: pairToken ?? null,
  };
}

export type HostRouteMode = "direct" | "relay";

export function normalizeHostRoute(raw: string | null | undefined): HostRouteMode | null {
  if (raw === "direct" || raw === "relay") return raw;
  return null;
}

export function formatEndpointDisplay(addr: string | null | undefined): string | null {
  const trimmed = addr?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export function formatHostTargetSummary(hostId: string, relayUrl?: string | null): string {
  const short = hostId.length > 16 ? `${hostId.slice(0, 12)}…` : hostId;
  return relayUrl ? `${short} · custom relay` : short;
}

export function formatProbeSuccess(result: HostStatusInfo): string {
  const ver = result.daemonVersion ? `termleveld v${result.daemonVersion}` : "termleveld";
  const route = normalizeHostRoute(result.transportMode);
  const routeText = route === "direct"
    ? "Direct P2P"
    : route === "relay"
      ? "Via Relay"
      : null;
  const rttText = result.rttMs != null && result.rttMs > 0 ? `${result.rttMs} ms` : null;
  const routePart = routeText
    ? rttText ? `${routeText} (${rttText})` : routeText
    : null;
  const parts = [ver, routePart, `${result.sessionCount} sessions`].filter(Boolean);
  return `Connected (${parts.join(", ")}).`;
}

export function hostStageText(stage: string | null | undefined): string {
  switch (stage) {
    case "daemon":
      return "Connecting to remote termleveld…";
    default:
      return "Connecting…";
  }
}

export function statusHeadline(
  info: HostStatusInfo | undefined,
  preview: boolean,
  busy: boolean,
): { text: string; tone: "muted-foreground" | "git-added" | "git-modified" | "destructive" } {
  if (preview) return { text: "Preview mode (not connected)", tone: "muted-foreground" };
  if (busy || info?.state === "connecting") {
    return { text: hostStageText(info?.connectStage), tone: "git-modified" };
  }
  if (!info) return { text: "Disconnected", tone: "muted-foreground" };
  if (info.state === "connected") {
    if (info.daemonStale) {
      const ver = info.daemonVersion ? `termleveld v${info.daemonVersion}` : "termleveld";
      const isLocal = info.id === "local" || info.kind === "local";
      return {
        text: isLocal
          ? `Connected · older ${ver} running (restart daemon to update)`
          : `Connected · older ${ver} running (update termleveld on host)`,
        tone: "git-modified",
      };
    }
    return {
      text: info.daemonVersion ? `Connected · termleveld v${info.daemonVersion}` : "Connected",
      tone: "git-added",
    };
  }
  if (info.state === "error") {
    return { text: info.error || "Connection failed", tone: "destructive" };
  }
  return { text: "Disconnected", tone: "muted-foreground" };
}

export function loadLocalClientIdSafe(onLoaded: (id: string | null) => void) {
  try {
    const fn = (Hosts as unknown as {
      clientId?: () => string | Promise<string>;
    }).clientId;
    if (typeof fn !== "function") {
      onLoaded(null);
      return;
    }
    const result = fn();
    if (typeof result === "string") {
      onLoaded(result);
    } else if (result && typeof result.then === "function") {
      void result.then(
        (resolved) => onLoaded(typeof resolved === "string" ? resolved : null),
        () => onLoaded(null),
      );
    } else {
      onLoaded(null);
    }
  } catch {
    onLoaded(null);
  }
}
