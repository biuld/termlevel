import { Hosts } from "termlevel/native";
import { isValidIrohEndpointId, isValidIrohRelayUrl } from "../../state";

export const IROH_TICKET_PREFIX = "termlevel-iroh:v1:";
const PAIR_TOKEN_RE = /^[0-9a-fA-F]{32,128}$/;

export interface ParsedIrohInput {
  endpointId: string;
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
 * Parses either a single-line `termlevel-iroh:v1:<base64url>` pairing/connection ticket
 * or a bare 64-character hex server `EndpointId`.
 */
export function parseIrohInput(raw: string): ParsedIrohInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      endpointId: "",
      relayUrl: null,
      directAddrs: [],
      pairToken: null,
      label: null,
      fromTicket: false,
      error: "Paste a `termlevel-iroh:v1:…` pairing ticket or a 64-character server Endpoint ID.",
    };
  }
  if (trimmed.startsWith(IROH_TICKET_PREFIX)) {
    const body = trimmed.slice(IROH_TICKET_PREFIX.length);
    if (!body || body.length > 2048) {
      return {
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Invalid Iroh ticket length.",
      };
    }
    const jsonText = decodeBase64UrlToUtf8(body);
    if (!jsonText) {
      return {
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Could not decode Iroh ticket.",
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
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Malformed Iroh ticket payload.",
      };
    }
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!isValidIrohEndpointId(id)) {
      return {
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Iroh ticket contains an invalid server Endpoint ID.",
      };
    }
    const rawRelay = typeof payload.relay === "string" ? payload.relay.trim() : "";
    if (rawRelay && !isValidIrohRelayUrl(rawRelay)) {
      return {
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Iroh ticket contains an invalid relay URL.",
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
        endpointId: "",
        relayUrl: null,
        directAddrs: [],
        pairToken: null,
        label: null,
        fromTicket: true,
        error: "Iroh ticket contains an invalid pairing token.",
      };
    }
    const rawLabel = typeof payload.label === "string" ? payload.label.trim() : "";
    return {
      endpointId: id.toLowerCase(),
      relayUrl: rawRelay || null,
      directAddrs,
      pairToken: rawToken ? rawToken.toLowerCase() : null,
      label: rawLabel && rawLabel.length <= 80 ? rawLabel : null,
      fromTicket: true,
    };
  }
  if (!isValidIrohEndpointId(trimmed)) {
    return {
      endpointId: "",
      relayUrl: null,
      directAddrs: [],
      pairToken: null,
      label: null,
      fromTicket: false,
      error: "Enter a `termlevel-iroh:v1:…` pairing ticket or a 64-character hex Endpoint ID.",
    };
  }
  return {
    endpointId: trimmed.toLowerCase(),
    relayUrl: null,
    directAddrs: [],
    pairToken: null,
    label: null,
    fromTicket: false,
  };
}

export function formatIrohTargetSummary(endpointId: string, relayUrl?: string | null): string {
  const short = endpointId.length > 16 ? `${endpointId.slice(0, 12)}…` : endpointId;
  return relayUrl ? `iroh ${short} · custom relay` : `iroh ${short}`;
}

export function loadLocalIrohIdSafe(onLoaded: (id: string | null) => void) {
  try {
    const fn = (Hosts as unknown as {
      irohClientId?: () => string | Promise<string>;
    }).irohClientId;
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
