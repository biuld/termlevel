export type GitNoticeAction = "fetch" | "pull" | "push";

export type GitNoticeMeta = {
  action: GitNoticeAction;
  groupId: string;
  repo: string;
  branch?: string;
};

export type NoticeMeta = {
  git?: GitNoticeMeta;
};

export type NotifyLevel = "info" | "success" | "error";

export type NotifyFn = (level: NotifyLevel, title: string, body: string, meta?: NoticeMeta) => void;

export function gitNoticeContext(git: { repo: string; branch?: string | null }) {
  return [git.repo, git.branch].filter(Boolean).join(" · ");
}

const PROGRAM_APP_NAMES: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  grok: "Grok",
  "grok-build": "Grok",
  pi: "Pi",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** Maps a machine-readable OSC 7501 `app` identifier to a human-readable display name. */
export function programAppName(app?: string | null): string | undefined {
  if (!app) return undefined;
  return Object.prototype.hasOwnProperty.call(PROGRAM_APP_NAMES, app) ? PROGRAM_APP_NAMES[app] : app;
}

/** Category label for an OSC 7501 program notification. */
export function programNoticeCategory(level: string, kind?: string | null): string {
  if (level === "error") return "Task failed";
  switch (kind) {
    case "permission": return "Needs approval";
    case "question": return "Needs an answer";
    case "auth": return "Sign-in required";
    default: return "Needs input";
  }
}

/** Fallback message when an OSC 7501 notification omits both `message` and `title`. */
export function programNoticeFallback(level: string, kind?: string | null, app?: string | null): string {
  const name = programAppName(app);
  if (level === "error") {
    return name ? `${name} task failed` : "Task failed in terminal";
  }
  switch (kind) {
    case "permission": return name ? `${name} needs your approval` : "Waiting for your approval";
    case "question": return name ? `${name} needs an answer` : "Waiting for your answer";
    case "auth": return name ? `${name} requires sign-in` : "Sign-in required to continue";
    default: return name ? `${name} needs your input` : "Waiting for your input";
  }
}
