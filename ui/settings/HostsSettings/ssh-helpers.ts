import { Hosts, type HostSpec, type HostStatusInfo, type SshConfigEntry } from "termlevel/native";
import { isValidHostId, isValidSshTarget, type RemoteHostConfig } from "../../state";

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
    port: host.port,
    remoteBin: host.remoteBin,
    socket: host.socket,
    relayUrl: host.relayUrl ?? null,
    directAddrs: directAddrs && directAddrs.length > 0 ? directAddrs : null,
    pairToken: pairToken ?? null,
  };
}

export function loadSshConfigSafe(onLoaded: (entries: SshConfigEntry[]) => void) {
  try {
    const fn = (Hosts as unknown as {
      discoverSshConfig?: () => SshConfigEntry[] | Promise<SshConfigEntry[]>;
    }).discoverSshConfig;
    if (typeof fn !== "function") {
      onLoaded([]);
      return;
    }
    const result = fn();
    if (Array.isArray(result)) {
      onLoaded(result);
    } else if (result && typeof result.then === "function") {
      void result.then(
        (resolved) => onLoaded(Array.isArray(resolved) ? resolved : []),
        () => onLoaded([]),
      );
    } else {
      onLoaded([]);
    }
  } catch {
    onLoaded([]);
  }
}

export interface ParsedSshInput {
  target: string;
  port: number | null;
  error?: string;
}

/**
 * Parses direct SSH destinations (`user@host`, `ssh-alias`), `ssh://` URLs,
 * `user@host:port`, or pasted terminal commands (`ssh -p 2222 user@host`).
 */
export function parseSshInput(raw: string): ParsedSshInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { target: "", port: null, error: "Enter an SSH host (e.g. user@host, ~/.ssh/config alias, or paste `ssh user@host`)." };
  }

  // Handle ssh://[user@]host[:port][/...]
  if (/^ssh:\/\//i.test(trimmed)) {
    const body = trimmed.replace(/^ssh:\/\//i, "").split("/")[0] ?? "";
    return parseHostPortToken(body);
  }

  // Handle pasted `ssh ...` command lines.
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length > 1 && parts[0].toLowerCase() === "ssh") {
    let user: string | null = null;
    let port: number | null = null;
    let destination: string | null = null;

    for (let i = 1; i < parts.length; i++) {
      const tok = parts[i];
      if (tok === "--") {
        if (i + 1 < parts.length) destination = parts[i + 1];
        break;
      }
      if (tok === "-p" && i + 1 < parts.length) {
        const parsed = parsePortNumber(parts[++i]);
        if (parsed.error) return { target: "", port: null, error: parsed.error };
        port = parsed.port;
        continue;
      }
      if (tok.startsWith("-p") && tok.length > 2) {
        const parsed = parsePortNumber(tok.slice(2));
        if (parsed.error) return { target: "", port: null, error: parsed.error };
        port = parsed.port;
        continue;
      }
      if (tok === "-l" && i + 1 < parts.length) {
        user = parts[++i];
        continue;
      }
      if (tok === "-i" || tok === "-o" || tok === "-F" || tok === "-J" || tok === "-W") {
        i++;
        continue;
      }
      if (tok.startsWith("-")) continue;
      if (!destination) destination = tok;
    }

    if (!destination) {
      return { target: "", port: null, error: "Could not find an SSH host in that command." };
    }
    const base = parseHostPortToken(destination);
    if (base.error) return base;
    const finalTarget = user && !base.target.includes("@") ? `${user}@${base.target}` : base.target;
    if (!isValidSshTarget(finalTarget)) {
      return { target: "", port: null, error: "Enter a valid SSH destination (e.g. user@host or ~/.ssh/config alias)." };
    }
    return { target: finalTarget, port: port ?? base.port };
  }

  // Single token: reject flags or stray spaces.
  if (parts.length > 1) {
    return { target: "", port: null, error: "Enter a valid SSH destination (e.g. user@host or paste `ssh user@host`)." };
  }
  return parseHostPortToken(trimmed);
}

function parseHostPortToken(token: string): ParsedSshInput {
  const trimmed = token.trim();
  if (!trimmed || trimmed.startsWith("-")) {
    return { target: "", port: null, error: "Enter a valid SSH destination (e.g. user@host or ~/.ssh/config alias)." };
  }

  // Match optional trailing `:port` when not an IPv6 literal with multiple colons.
  const colonIdx = trimmed.lastIndexOf(":");
  const firstColon = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx === firstColon) {
    const hostPart = trimmed.slice(0, colonIdx);
    const portPart = trimmed.slice(colonIdx + 1);
    if (/^\d+$/.test(portPart)) {
      const parsedPort = parsePortNumber(portPart);
      if (parsedPort.error) return { target: "", port: null, error: parsedPort.error };
      if (!isValidSshTarget(hostPart)) {
        return { target: "", port: null, error: "Enter a valid SSH destination (e.g. user@host or ~/.ssh/config alias)." };
      }
      return { target: hostPart, port: parsedPort.port };
    }
  }

  if (!isValidSshTarget(trimmed)) {
    return { target: "", port: null, error: "Enter a valid SSH destination (e.g. user@host or ~/.ssh/config alias)." };
  }
  return { target: trimmed, port: null };
}

export function parsePortNumber(raw: string): { port: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { port: null };
  if (!/^\d+$/.test(trimmed)) {
    return { port: null, error: "SSH port must be a number between 1 and 65535." };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    return { port: null, error: "SSH port must be between 1 and 65535." };
  }
  return { port: value };
}

/** Extracts the hostname portion from `user@host` for `ssh-keygen -R`. */
export function sshHostOnly(target: string): string {
  const at = target.lastIndexOf("@");
  return at >= 0 ? target.slice(at + 1) : target;
}

/** Suggests a clean default label from an SSH target. */
export function suggestHostLabel(target: string): string {
  const host = sshHostOnly(target).trim();
  return host || target.trim();
}

/** Human-friendly label for the active SSH connection phase. */
export function hostStageText(stage: string | null | undefined): string {
  switch (stage) {
    case "ssh":
      return "Connecting via SSH…";
    case "iroh":
      return "Connecting via Iroh P2P…";
    case "auth":
      return "Waiting for authentication…";
    case "daemon":
      return "Connecting to remote termleveld…";
    default:
      return "Connecting…";
  }
}

export function formatSshCopyIdCommand(target: string, port: number | null): string {
  return port ? `ssh-copy-id -p ${port} ${target}` : `ssh-copy-id ${target}`;
}

export function formatKnownHostsResetCommand(target: string, port: number | null): string {
  const host = sshHostOnly(target);
  return port && port !== 22 ? `ssh-keygen -R "[${host}]:${port}"` : `ssh-keygen -R ${host}`;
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
      return {
        text: `Connected · older ${ver} running (restart daemon to update)`,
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
