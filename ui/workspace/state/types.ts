import type { GroupColor } from "../../shared/theme";
import type { SessionStore, SettingsStore } from "../../state";
import type { WorkspaceSnapshot } from "../workspace-snapshot";

/** Rust owns protocol facts, aggregation and presentation semantics. */
export type TabProgress = import("termlevel/native").ProgressInfo;
export type TabActivity = import("termlevel/native").ActivityInfo;
export type TabStatus = import("termlevel/native").TerminalStatusInfo;
export type TabContext = import("termlevel/native").SessionContext;
export type TabUserVar = import("termlevel/native").UserVar;

export interface Tab {
  id: string;
  title: string;
  groupId: string | null;
  pinned: boolean;
  cwd: string;
  state?: string;
  exitCode?: number | null;
  error?: string | null;
  inputWarning?: string | null;
  customTitle?: boolean;
  bell?: boolean;
  progress?: TabProgress | null;
  activity?: TabActivity | null;
  status?: TabStatus;
  statusRevision?: number;
  shellPhase?: string;
  /** Last command line reported by OSC 133. Runtime-only. */
  lastCommand?: string;
  /** Last exit code reported by OSC 133 D. Runtime-only. */
  lastExitCode?: number;
  /** Latest OSC 7 / ConEmu / iTerm2 working directory. Runtime-only. */
  liveCwd?: string;
  /** OSC 1 icon name, distinct from the title. Runtime-only. */
  iconName?: string;
  /** Current OSC 3008 hierarchical context. Runtime-only. */
  context?: TabContext | null;
  /** Latest ConEmu OSC 9;11 task comment. Runtime-only. */
  comment?: string;
  /** OSC 1337 SetUserVar values. Runtime-only. */
  userVars?: TabUserVar[];
  /** OSC 22 pointer shape. Runtime-only. */
  mouseShape?: string;
  /** OSC 133 semantic-prompt state. Runtime-only. */
  atPrompt?: boolean;
}

export interface DaemonGroupMeta {
  id: string;
  title: string;
  cwd: string;
  color: string;
}

export interface SessionListItem {
  id: string; cwd: string; title: string; state: string; exitCode?: number | null;
  error?: string | null; progress?: TabProgress | null; activity?: TabActivity | null;
  currentCwd?: string | null; iconName?: string; context?: TabContext | null; comment?: string; userVars?: TabUserVar[]; mouseShape?: string; atPrompt?: boolean;
  status?: TabStatus; statusRevision?: number; shellPhase?: string; lastCommand?: string | null; lastExitCode?: number | null;
  groupId?: string | null;
}

export interface SessionRetryParams {
  sessionId: string;
  cwd?: string;
  shell?: string;
  groupId?: string;
}

export interface SessionTransport {
  cwd: string;
  list(): SessionListItem[];
  open(cwd: string, hostId?: string, groupId?: string): SessionListItem;
  retry?(params: SessionRetryParams): SessionListItem | Promise<SessionListItem>;
  close(id: string): void;
  detach?(id: string): void;
  isHostConnected?(hostId: string): boolean;
  listGroups?(hostId?: string): DaemonGroupMeta[];
  upsertGroup?(hostId: string | undefined, group: DaemonGroupMeta): void;
  removeGroup?(hostId: string | undefined, groupId: string): void;
  setSessionGroup?(sessionId: string, groupId: string | null): void;
}

export interface TabGroup {
  id: string;
  title: string;
  cwd: string;
  color: GroupColor;
  collapsed: boolean;
  /** Remote SSH host ID when this group targets a remote `termleveld`. */
  hostId?: string;
  /** Authoritative group ID in the target host's `termleveld` (defaults to `id` locally). */
  remoteGroupId?: string;
}

export interface WorkspaceOptions {
  /** The document restored from storage. Null or omitted on a first launch. */
  snapshot?: WorkspaceSnapshot | null;
  /** Shared persistent settings store. Created from legacy snapshot fields when omitted. */
  settings?: SettingsStore;
  /** Shared session-scoped ephemeral store. Created fresh when omitted. */
  session?: SessionStore;
}
