import { isHostIconId, type HostIconId } from "../shared/host-icons";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import {
  isValidEnvVarName,
  MAX_SESSION_ENV_VARS,
  newTabDirectories,
  type NewTabDirectory,
  type SessionEnvVar,
} from "./session-config";

export const SETTINGS_VERSION = 1;

export type TerminalIdentity = "termlevel" | "ghostty";
export type TerminalCursorStyle = "block" | "hollow" | "underline" | "bar";
export type TabDropAction = "group" | "split";
export type Appearance = "system" | "light" | "dark";
export type SidebarPosition = "left" | "right";
export type LinkEditor = "system" | "files" | "zed" | "custom";
export type ChangedFilesView = "tree" | "list";
export type DiffLayout = "unified" | "split";
export type EditorTabSize = 2 | 4 | 8 | null;
export type EditorHardTabs = boolean | null;
export type EditorAutoSave = "off" | "afterDelay" | "onFocusChange";
export const editorAutoSaveModes: readonly EditorAutoSave[] = ["off", "afterDelay", "onFocusChange"];
/** How much of the desktop shows through the frosted macOS window floor. */
export type WindowTranslucency = "off" | "low" | "medium" | "high";
export const windowTranslucencies: readonly WindowTranslucency[] = ["off", "low", "medium", "high"];

/** A user regex and its replacement template; `$0`/`$1` follow Rust's regex crate. */
export interface LinkRule {
  pattern: string;
  template: string;
}

export type RemoteHostKind = "remote";

export type PortForwardLocalHost = "127.0.0.1" | "::1" | "0.0.0.0";

/** A persisted local-to-remote TCP port-forwarding rule bound to a remote host. */
export interface PortForwardConfig {
  id: string;
  label?: string | null;
  localHost?: PortForwardLocalHost;
  /** Local TCP port (`0` auto-assigns an ephemeral free port). */
  localPort: number;
  /** Target host reachable from the remote daemon (default `"127.0.0.1"`). */
  remoteHost: string;
  /** Target TCP port on the remote host (`1..=65535`). */
  remotePort: number;
  /** Automatically start forwarding whenever this host connects. */
  autoStart?: boolean;
}

/** A configured remote `termleveld` host persisted in global application settings. */
export interface RemoteHostConfig {
  id: string;
  label: string;
  kind: RemoteHostKind;
  /** 64-character hex remote Host ID. */
  target: string;
  /** Optional custom relay URL (`https://...` or `http://...`). */
  relayUrl?: string | null;
  icon?: HostIconId | null;
  /** Whether to silently auto-connect to this remote host when Termlevel launches. */
  autoConnect?: boolean;
  /** Persisted TCP port-forwarding rules for this remote host. */
  portForwards?: PortForwardConfig[];
}

/**
 * Effective startup auto-connect policy for a configured remote host.
 * Explicit boolean values always win; legacy configs without `autoConnect`
 * preserve the prior behavior of auto-connecting only when the workspace
 * already has groups or tabs on that host.
 */
export function resolveHostAutoConnect(
  host: Pick<RemoteHostConfig, "id" | "autoConnect">,
  usedHostIds?: ReadonlySet<string>,
): boolean {
  return host.autoConnect ?? (usedHostIds?.has(host.id) ?? false);
}

export const SIDEBAR_PET_HEIGHT_MIN = 48;
export const SIDEBAR_PET_HEIGHT_DEFAULT = 112;
export const SIDEBAR_PET_HEIGHT_MAX = 320;

export function clampSidebarPetHeight(value: number): number {
  return Math.min(SIDEBAR_PET_HEIGHT_MAX, Math.max(SIDEBAR_PET_HEIGHT_MIN, Math.round(value)));
}

export const linkEditors: readonly LinkEditor[] = ["system", "files", "zed", "custom"];

/** Global application settings, persisted independently of workspace layout under `Storage["settings"]`. */
export interface SettingsSnapshot {
  version: number;
  appearance: Appearance;
  sidebarPosition: SidebarPosition;
  /** Frosted window floor strength on macOS; panels always stay opaque. */
  windowTranslucency: WindowTranslucency;
  /** Null when the stored family is absent or not a known choice. */
  interfaceFont: string | null;
  monoFont: string | null;
  fontSize: number | null;
  scrollback: number | null;
  terminalIdentity: TerminalIdentity;
  /** Inject bundled OSC 133 and OSC 7 hooks into new zsh, bash, and fish shells. */
  shellIntegration: boolean;
  /** Custom shell executable path for new local sessions (`null` uses system default). */
  defaultShell: string | null;
  /** Extra POSIX-quoted arguments passed to new local shells (`null` for none). */
  defaultShellArgs: string | null;
  /** Start new shells as login shells (`-l` / login profile). */
  loginShell: boolean;
  /** How new ungrouped tabs choose their starting directory. */
  newTabDirectory: NewTabDirectory;
  /** Custom default starting directory for new ungrouped local tabs (`null` uses `~`). */
  defaultWorkingDirectory: string | null;
  /** Additional environment variables applied when spawning new sessions. */
  sessionEnv: SessionEnvVar[];
  cursorStyle: TerminalCursorStyle;
  /** Open Search Everywhere when tapping Shift twice. */
  doubleShiftSearch: boolean;
  workingIndicator: WorkingIndicatorKind;
  /** Show a Codex Pet sprite in the sidebar when pets exist in `~/.codex/pets/`. */
  sidebarPet: boolean;
  /** Selected Codex Pet ID from `~/.codex/pets/`, or `null` to use the first installed pet. */
  sidebarPetId: string | null;
  /** Expanded height in points of the sidebar pet stage (drag-resizable). */
  sidebarPetHeight: number;
  tabDropAction: TabDropAction;
  /** Show every notification as a macOS banner; the app still asks the system. */
  systemNotifications: boolean;
  /** Keep a Termlevel status icon in the macOS menu bar while open. */
  showInMenuBar: boolean;
  /** Show the live session count next to the menu bar icon. */
  showSessionCountInMenuBar: boolean;
  /** Detach and keep daemon sessions running on window close / Cmd+Q. */
  keepSessionsOnQuit: boolean;
  /** Exclude the window from screenshots, screen recordings, and screen sharing. */
  hideFromScreenCapture: boolean;
  /** Show dotfiles and hidden folders in the Files tree. */
  showHiddenFiles: boolean;
  /** Automatically expand folders and center the active editor tab in the Files tree. */
  autoFocusActiveFile: boolean;
  /** Preferred diff layout for working-tree and commit diffs. */
  diffLayout: DiffLayout;
  /** Treat whitespace-only line differences as unchanged in diffs. */
  diffIgnoreWhitespace: boolean;
  /** Preferred layout for History commit changed files (tree or flat list). */
  changedFilesView: ChangedFilesView;
  /** Wrap long lines at the editor viewport width. */
  editorSoftWrap: boolean;
  /** Tab/indent width in columns (`null` uses the language default). */
  editorTabSize: EditorTabSize;
  /** Indent with tabs (`true`), spaces (`false`), or language default (`null`). */
  editorHardTabs: EditorHardTabs;
  /** Independent editor font size in points (`null` uses body size, 12 pt). */
  editorFontSize: number | null;
  /** Column ruler guides in the source editor (e.g. `[80, 120]`). */
  editorRulers: number[];
  /** Draw indentation guides in source editors. */
  editorIndentGuides: boolean;
  /** Automatically close matching brackets and quotes while typing. */
  editorAutoClose: boolean;
  /** Render visible markers for spaces and tabs in source editors. */
  editorShowWhitespaces: boolean;
  /** Automatic save behavior for dirty text buffers. */
  editorAutoSave: EditorAutoSave;
  /** Strip trailing spaces and tabs from every line when saving. */
  editorTrimTrailingWhitespace: boolean;
  /** Show the current line's Git blame summary in the editor status bar. */
  editorGitBlameStatusBar: boolean;
  /** Render a recency heatmap in the gutter and highlight lines from the active commit. */
  editorGitHeatmap: boolean;
  /** Render file and symbol Git CodeLens blocks above declarations. */
  editorGitCodeLens: boolean;
  /** Render a subtle end-of-line inline Git blame annotation on the active cursor line. */
  editorGitInlineBlame: boolean;
  /** How local file links open. */
  openLinkEditor: LinkEditor;
  /** Argv template for the custom editor; `{path}`, `{line}`, `{column}`. */
  openLinkCommand: string | null;
  /** Comma/space-separated URL schemes. Empty means NSH's safe defaults. */
  linkSchemes: string | null;
  /** Detect plain-text URLs while hovering. */
  linkUrls: boolean;
  /** Detect plain-text local paths and file:// targets while hovering. */
  linkPaths: boolean;
  /** Extra token rules tried after built-in URL/path detection. */
  linkRules: LinkRule[];
  /** Configured remote `termleveld` hosts. */
  hosts: RemoteHostConfig[];
}

const appearances: readonly string[] = ["system", "light", "dark"];
const cursorStyles: readonly string[] = ["block", "hollow", "underline", "bar"];
const workingIndicators: readonly string[] = ["bars", "vinyl", "wave", "beat"];

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string" || value.length > max) return null;
  if (value.includes("\0") || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

function parseSessionEnv(value: unknown): SessionEnvVar[] {
  const entries: SessionEnvVar[] = [];
  if (!Array.isArray(value)) return entries;
  for (const item of value) {
    if (entries.length === MAX_SESSION_ENV_VARS) break;
    const raw = object(item);
    if (!raw) continue;
    const name = boundedText(raw.name, 128)?.trim() ?? "";
    const envVal = typeof raw.value === "string" && raw.value.length <= 2048 && !raw.value.includes("\0")
      ? raw.value
      : null;
    if (isValidEnvVarName(name) && envVal !== null) {
      entries.push({ name, value: envVal });
    }
  }
  return entries;
}

function parseLinkRules(value: unknown): LinkRule[] {
  const rules: LinkRule[] = [];
  if (!Array.isArray(value)) return rules;
  for (const entry of value) {
    if (rules.length === 8) break;
    const rule = object(entry);
    if (!rule) continue;
    const pattern = boundedText(rule.pattern, 256);
    const template = boundedText(rule.template, 512);
    if (pattern && template) rules.push({ pattern, template });
  }
  return rules;
}

export function isValidHostId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && id !== "local" && !id.includes("::") && !/[\s\u0000-\u001f\u007f]/.test(id);
}

export function isValidRemoteHostId(target: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(target);
}

export function isValidRelayUrl(url: string): boolean {
  if (url.length === 0 || url.length > 256) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
  if (!url.startsWith("https://") && !url.startsWith("http://")) return false;
  const rest = url.slice(url.indexOf("://") + 3);
  return rest.length > 0 && !rest.startsWith("/");
}

function parsePortForwards(value: unknown): PortForwardConfig[] {
  const out: PortForwardConfig[] = [];
  if (!Array.isArray(value)) return out;
  const seen = new Set<string>();
  for (const entry of value) {
    if (out.length === 64) break;
    const raw = object(entry);
    if (!raw) continue;
    const id = boundedText(raw.id, 80)?.trim() ?? "";
    if (!id || /[\s\u0000-\u001f\u007f]/.test(id) || seen.has(id)) continue;
    const localPort = typeof raw.localPort === "number" && Number.isInteger(raw.localPort)
      && raw.localPort >= 0 && raw.localPort <= 65535
      ? raw.localPort
      : null;
    const remotePort = typeof raw.remotePort === "number" && Number.isInteger(raw.remotePort)
      && raw.remotePort >= 1 && raw.remotePort <= 65535
      ? raw.remotePort
      : null;
    if (localPort === null || remotePort === null) continue;
    const rawLocalHost = typeof raw.localHost === "string" ? raw.localHost.trim() : "";
    const localHost: PortForwardLocalHost = rawLocalHost === "::1" || rawLocalHost === "0.0.0.0"
      ? rawLocalHost
      : "127.0.0.1";
    const remoteHost = boundedText(raw.remoteHost, 255)?.trim() || "127.0.0.1";
    if (/[\s\u0000-\u001f\u007f]/.test(remoteHost)) continue;
    const label = boundedText(raw.label, 80)?.trim() || null;
    const autoStart = raw.autoStart === true;
    seen.add(id);
    out.push({
      id,
      ...(label ? { label } : {}),
      ...(localHost !== "127.0.0.1" ? { localHost } : {}),
      localPort,
      remoteHost,
      remotePort,
      ...(autoStart ? { autoStart: true } : {}),
    });
  }
  return out;
}

function parseHosts(value: unknown): RemoteHostConfig[] {
  const hosts: RemoteHostConfig[] = [];
  if (!Array.isArray(value)) return hosts;
  const seen = new Set<string>();
  for (const entry of value) {
    if (hosts.length === 32) break;
    const raw = object(entry);
    if (!raw || (raw.kind !== "remote" && raw.kind !== "iroh")) continue;
    const id = boundedText(raw.id, 64)?.trim() ?? "";
    const rawTarget = boundedText(raw.target, 256)?.trim() ?? "";
    if (!isValidHostId(id) || seen.has(id) || !isValidRemoteHostId(rawTarget)) continue;
    const target = rawTarget.toLowerCase();
    const rawRelay = boundedText(raw.relayUrl, 256)?.trim() ?? "";
    const relayUrl = rawRelay && isValidRelayUrl(rawRelay) ? rawRelay : null;
    const label = boundedText(raw.label, 80)?.trim() || `host-${target.slice(0, 8)}`;
    const icon = isHostIconId(raw.icon) ? raw.icon : null;
    const autoConnect = typeof raw.autoConnect === "boolean" ? raw.autoConnect : undefined;
    const portForwards = parsePortForwards(raw.portForwards);
    seen.add(id);
    hosts.push({
      id,
      label,
      kind: "remote",
      target,
      relayUrl,
      ...(icon ? { icon } : {}),
      ...(autoConnect !== undefined ? { autoConnect } : {}),
      ...(portForwards.length > 0 ? { portForwards } : {}),
    });
  }
  return hosts;
}

function parseRulers(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    if (out.length === 4) break;
    if (typeof item === "number" && Number.isInteger(item) && item >= 20 && item <= 240 && !out.includes(item)) {
      out.push(item);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Extracts normalized settings fields from a validated v1 JSON object (settings or legacy workspace). */
export function parseSettingsRecord(document: Record<string, unknown>): SettingsSnapshot {
  return {
    version: SETTINGS_VERSION,
    appearance: typeof document.appearance === "string" && appearances.includes(document.appearance)
      ? document.appearance as Appearance
      : "system",
    sidebarPosition: document.sidebarPosition === "left" ? "left" : "right",
    windowTranslucency: typeof document.windowTranslucency === "string"
      && (windowTranslucencies as readonly string[]).includes(document.windowTranslucency)
      ? document.windowTranslucency as WindowTranslucency
      : "medium",
    interfaceFont: nonEmpty(document.interfaceFont),
    monoFont: nonEmpty(document.monoFont),
    fontSize: finite(document.fontSize),
    scrollback: finite(document.scrollback),
    terminalIdentity: document.terminalIdentity === "ghostty" ? "ghostty" : "termlevel",
    shellIntegration: document.shellIntegration !== false,
    defaultShell: boundedText(document.defaultShell, 512)?.trim() || null,
    defaultShellArgs: boundedText(document.defaultShellArgs, 1024)?.trim() || null,
    loginShell: document.loginShell !== false,
    newTabDirectory: typeof document.newTabDirectory === "string"
      && (newTabDirectories as readonly string[]).includes(document.newTabDirectory)
      ? document.newTabDirectory as NewTabDirectory
      : "inherit",
    defaultWorkingDirectory: boundedText(document.defaultWorkingDirectory, 512)?.trim() || null,
    sessionEnv: parseSessionEnv(document.sessionEnv),
    cursorStyle: typeof document.cursorStyle === "string" && cursorStyles.includes(document.cursorStyle)
      ? document.cursorStyle as TerminalCursorStyle
      : "block",
    doubleShiftSearch: document.doubleShiftSearch !== false,
    workingIndicator: typeof document.workingIndicator === "string" && workingIndicators.includes(document.workingIndicator)
      ? document.workingIndicator as WorkingIndicatorKind
      : "bars",
    sidebarPet: document.sidebarPet !== false,
    sidebarPetId: boundedText(document.sidebarPetId, 80)?.trim() || null,
    sidebarPetHeight: (() => {
      const n = finite(document.sidebarPetHeight);
      return n !== null ? clampSidebarPetHeight(n) : SIDEBAR_PET_HEIGHT_DEFAULT;
    })(),
    tabDropAction: document.tabDropAction === "split" ? "split" : "group",
    systemNotifications: document.systemNotifications === true,
    showInMenuBar: document.showInMenuBar !== false,
    showSessionCountInMenuBar: document.showSessionCountInMenuBar !== false,
    keepSessionsOnQuit: document.keepSessionsOnQuit !== false,
    hideFromScreenCapture: document.hideFromScreenCapture === true,
    showHiddenFiles: document.showHiddenFiles === true,
    autoFocusActiveFile: document.autoFocusActiveFile !== undefined
      ? document.autoFocusActiveFile !== false
      : document.autoRevealActiveFile !== false,
    diffLayout: document.diffLayout === "split" ? "split" : "unified",
    diffIgnoreWhitespace: document.diffIgnoreWhitespace === true,
    changedFilesView: document.changedFilesView === "list" ? "list" : "tree",
    editorSoftWrap: document.editorSoftWrap === true,
    editorTabSize: document.editorTabSize === 2 || document.editorTabSize === 4 || document.editorTabSize === 8
      ? document.editorTabSize
      : null,
    editorHardTabs: typeof document.editorHardTabs === "boolean" ? document.editorHardTabs : null,
    editorFontSize: (() => {
      const n = finite(document.editorFontSize);
      return n !== null ? Math.min(24, Math.max(10, Math.round(n))) : null;
    })(),
    editorRulers: parseRulers(document.editorRulers),
    editorIndentGuides: document.editorIndentGuides !== false,
    editorAutoClose: document.editorAutoClose !== false,
    editorShowWhitespaces: document.editorShowWhitespaces === true,
    editorAutoSave: typeof document.editorAutoSave === "string"
      && (editorAutoSaveModes as readonly string[]).includes(document.editorAutoSave)
      ? document.editorAutoSave as EditorAutoSave
      : "off",
    editorTrimTrailingWhitespace: document.editorTrimTrailingWhitespace === true,
    editorGitBlameStatusBar: document.editorGitBlameStatusBar !== false,
    editorGitHeatmap: document.editorGitHeatmap === true,
    editorGitCodeLens: document.editorGitCodeLens !== false,
    editorGitInlineBlame: document.editorGitInlineBlame !== false,
    openLinkEditor: typeof document.openLinkEditor === "string" && (linkEditors as readonly string[]).includes(document.openLinkEditor)
      ? document.openLinkEditor as LinkEditor
      : "system",
    openLinkCommand: boundedText(document.openLinkCommand, 1024) || null,
    linkSchemes: boundedText(document.linkSchemes, 512) || null,
    linkUrls: document.linkUrls !== false,
    linkPaths: document.linkPaths !== false,
    linkRules: parseLinkRules(document.linkRules),
    hosts: parseHosts(document.hosts),
  };
}

/** Parses a stored settings JSON document. Corrupt or incompatible versions return null. */
export function parseSettingsSnapshot(raw: string): SettingsSnapshot | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const document = object(value);
  if (!document || document.version !== SETTINGS_VERSION) return null;
  return parseSettingsRecord(document);
}

/** Migrates global settings from a legacy v1 `Storage["workspace"]` JSON document when `Storage["settings"]` is absent. */
export function migrateLegacySettings(rawWorkspace: string): SettingsSnapshot | null {
  let value: unknown;
  try {
    value = JSON.parse(rawWorkspace);
  } catch {
    return null;
  }
  const document = object(value);
  if (!document || document.version !== 1) return null;
  const parsed = parseSettingsRecord(document);
  if (document.showHiddenFiles === undefined) {
    const legacyFiles = object(document.files);
    if (legacyFiles && Object.values(legacyFiles).some((entry) => object(entry)?.showHidden === true)) {
      return { ...parsed, showHiddenFiles: true };
    }
  }
  return parsed;
}

export function serializeSettingsSnapshot(snapshot: SettingsSnapshot): string {
  return JSON.stringify(snapshot);
}
