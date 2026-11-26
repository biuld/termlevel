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
