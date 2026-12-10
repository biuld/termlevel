export type NewTabDirectory = "inherit" | "home" | "custom";
export const newTabDirectories: readonly NewTabDirectory[] = ["inherit", "home", "custom"];

export interface SessionEnvVar {
  name: string;
  value: string;
}

export const MAX_SESSION_ENV_VARS = 32;

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isValidEnvVarName(name: string): boolean {
  return name.length > 0 && name.length <= 128 && ENV_NAME_RE.test(name);
}

/** Filters out blank or invalid environment entries before spawning a session. */
export function sanitizeSessionEnv(entries: readonly SessionEnvVar[]): SessionEnvVar[] {
  const out: SessionEnvVar[] = [];
  for (const entry of entries) {
    if (out.length >= MAX_SESSION_ENV_VARS) break;
    const name = entry.name.trim();
    if (!isValidEnvVarName(name)) continue;
    if (entry.value.includes("\0")) continue;
    out.push({ name, value: entry.value });
  }
  return out;
}

export interface ParsedShellArgs {
  args: string[];
  error: string | null;
}

/**
 * Splits a shell argument string using POSIX-style quoting (`'...'`, `"..."`,
 * and backslash escapes) without invoking an intermediate shell.
 */
export function parseShellArgs(input: string): ParsedShellArgs {
  const args: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        i++;
        continue;
      }
      if (ch === "\\" && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 2;
          continue;
        }
      }
      current += ch;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (inToken) {
        args.push(current);
        current = "";
        inToken = false;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      i++;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return { args: [], error: "Trailing backslash in shell arguments." };
      }
      current += input[i + 1];
      inToken = true;
      i += 2;
      continue;
    }
    current += ch;
    inToken = true;
    i++;
  }

  if (quote !== null) {
    return { args: [], error: `Unclosed ${quote === "'" ? "single" : "double"} quote in shell arguments.` };
  }
  if (inToken) args.push(current);
  return { args, error: null };
}

/** Resolves the initial directory for a newly created terminal tab. */
export function resolveNewTabCwd(params: {
  explicitDirectory?: string;
  groupCwd?: string;
  targetHostId?: string;
  activeTabCwd?: string;
  activeTabHostId?: string;
  newTabDirectory: NewTabDirectory;
  defaultWorkingDirectory: string;
}): string {
  if (params.explicitDirectory) return params.explicitDirectory;
  if (params.groupCwd) return params.groupCwd;
  const targetHost = params.targetHostId || "local";
  const isRemote = targetHost !== "local";
  if (params.newTabDirectory === "home") return "~";
  if (params.newTabDirectory === "custom") {
    if (isRemote) return "~";
    const custom = params.defaultWorkingDirectory.trim();
    return custom || "~";
  }
  // "inherit": follow the active terminal only when it lives on the same host.
  const activeHost = params.activeTabHostId || "local";
  if (activeHost === targetHost && params.activeTabCwd) {
    return params.activeTabCwd;
  }
  return "~";
}

export interface SessionLaunchSettings {
  defaultShell: () => string;
  defaultShellArgs: () => string;
  loginShell: () => boolean;
  sessionEnv: () => SessionEnvVar[];
  terminalIdentity: () => string;
  shellIntegration: () => boolean;
}

/** Builds native `Sessions.open` options, keeping local shell paths isolated from remote hosts. */
export function buildSessionOpenOptions(params: {
  cwd: string;
  foreground: string;
  background: string;
  hostId?: string;
  groupId?: string;
  overrideShell?: string;
  settings: SessionLaunchSettings;
}) {
  const isRemote = !!params.hostId && params.hostId !== "local";
  const configuredShell = isRemote ? "" : params.settings.defaultShell().trim();
  const shell = params.overrideShell || configuredShell || undefined;
  const parsedArgs = isRemote ? { args: [], error: null } : parseShellArgs(params.settings.defaultShellArgs());
  const args = parsedArgs.error === null && parsedArgs.args.length > 0 ? parsedArgs.args : undefined;
  const env = sanitizeSessionEnv(params.settings.sessionEnv());
  return {
    cwd: params.cwd,
    foreground: params.foreground,
    background: params.background,
    shell,
    args,
    loginShell: params.settings.loginShell(),
    env: env.length > 0 ? env : undefined,
    identity: params.settings.terminalIdentity(),
    hostId: params.hostId ?? null,
    groupId: params.groupId ?? null,
    shellIntegration: params.settings.shellIntegration(),
  };
}

/** Builds native `Sessions.retry` options for in-place recovery of a failed/exited session. */
export function buildSessionRetryOptions(params: {
  sessionId: string;
  cwd?: string;
  shell?: string;
  groupId?: string;
  isRemote: boolean;
  foreground: string;
  background: string;
  overrideShell?: string;
  settings: SessionLaunchSettings;
}) {
  const configuredShell = params.isRemote ? "" : params.settings.defaultShell().trim();
  const shell = params.shell !== undefined
    ? params.shell
    : (params.overrideShell ?? (configuredShell || null));
  const parsedArgs = params.isRemote ? { args: [], error: null } : parseShellArgs(params.settings.defaultShellArgs());
  const args = parsedArgs.error === null ? parsedArgs.args : [];
  const env = sanitizeSessionEnv(params.settings.sessionEnv());
  return {
    sessionId: params.sessionId,
    cwd: params.cwd ?? null,
    foreground: params.foreground,
    background: params.background,
    shell,
    args: params.isRemote ? undefined : args,
    replaceArgs: params.isRemote ? undefined : true,
    loginShell: params.settings.loginShell(),
    env,
    replaceEnv: true,
    identity: params.settings.terminalIdentity(),
    groupId: params.groupId ?? null,
    shellIntegration: params.settings.shellIntegration(),
  };
}
