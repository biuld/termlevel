import { Text, token, View, type CanvasRenderingContext2D as CanvasContext } from "nsh";
import { RefHint } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage as formatError, gitStatusColor, pathBasename } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { GraphRow } from "../commit-graph";
import type { GitBranch, GitCommit, GitCommitDetail, GitCommitFile, GitTransport } from "../git-types";
import type { RepositorySession } from "../repository-session";
import type { Workspace } from "../../workspace/state";

export const LOG_PAGE = 200;
export const ROW_HEIGHT = 30;
export const COMPACT_ROW_HEIGHT = 46;
export const LANE_GAP = 14;
export const GRAPH_LEFT = 12;

export { RefHint };

export function errorMessage(error: unknown) {
  return formatError(error, "Git request failed.");
}

export const pathName = pathBasename;
export const statusColor = gitStatusColor;

export function formatDate(timestamp: number) {
  const date = new Date(timestamp * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fullDate(timestamp: number) {
  const date = new Date(timestamp * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortRef(ref: string) {
  if (ref.startsWith("HEAD -> ")) return ref.slice(8);
  if (ref.startsWith("tag: ")) return ref.slice(5);
  return ref;
}

export function refColor(ref: string, kind?: GitBranch["kind"]) {
  if (ref.startsWith("HEAD")) return token("primary");
  if (ref.startsWith("tag: ") || kind === "tag") return token("notification-warning");
  if (kind === "local") return token("group-green");
  if (kind === "remote") return token("group-purple");
  if (ref.includes("/")) return token("group-purple");
  return token("group-green");
}

/** The unified-diff section for one path, or empty when the commit has no text diff for it. */
export function patchForFile(patch: string, path: string): string {
  if (!patch) return "";
  const sections: string[][] = [];
  let section: string[] | null = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (section) sections.push(section);
      section = [line];
    } else if (section) {
      section.push(line);
    }
  }
  if (section) sections.push(section);
  // A hand-written patch (or a preview fixture) may have no `diff --git` lines.
  if (!sections.length) sections.push(patch.split("\n"));
  for (const lines of sections) {
    if (lines.some((line) => line.startsWith("Binary files ") || line.startsWith("GIT binary patch"))) {
      continue;
    }
    const paths = new Set<string>();
    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
        if (match) {
          paths.add(match[1]);
          paths.add(match[2]);
        }
      } else if (line.startsWith("+++ b/") || line.startsWith("--- a/")) {
        paths.add(line.slice(6).replace(/\t.*$/, ""));
      } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
        paths.add(line.slice(line.indexOf("to ") + 3));
      } else if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
        paths.add(line.slice(line.indexOf("from ") + 5));
      }
    }
    if (paths.has(path)) return lines.join("\n");
  }
  return "";
}

/** Count added and deleted lines across unified diff hunks. */
export function patchLineStats(patch: string): { additions: number; deletions: number } {
  if (!patch) return { additions: 0, deletions: 0 };
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

export function commitLineStats(detail: GitCommitDetail): { additions: number; deletions: number } {
  if (typeof detail.additions === "number" || typeof detail.deletions === "number") {
    return { additions: detail.additions ?? 0, deletions: detail.deletions ?? 0 };
  }
  return patchLineStats(detail.patch);
}

/** Parse added/deleted line counts per file in one O(lines) pass over a commit patch. */
export function patchLineStatsByFile(patch: string): Map<string, { additions: number; deletions: number }> {
  const result = new Map<string, { additions: number; deletions: number }>();
  if (!patch) return result;
  let paths: string[] = [];
  let inHunk = false;
  let binary = false;
  let additions = 0;
  let deletions = 0;
  const flush = () => {
    if (binary || paths.length === 0) return;
    const counts = { additions, deletions };
    for (const p of paths) result.set(p, counts);
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      paths = [];
      inHunk = false;
      binary = false;
      additions = 0;
      deletions = 0;
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (match) {
        paths.push(match[1]);
        if (match[2] !== match[1]) paths.push(match[2]);
      }
      continue;
    }
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      binary = true;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("+++ b/") || line.startsWith("--- a/")) {
        const p = line.slice(6).replace(/\t.*$/, "");
        if (p && !paths.includes(p)) paths.push(p);
      } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
        const p = line.slice(line.indexOf("to ") + 3);
        if (p && !paths.includes(p)) paths.push(p);
      } else if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
        const p = line.slice(line.indexOf("from ") + 5);
        if (p && !paths.includes(p)) paths.push(p);
      } else if (line.startsWith("@@")) {
        inHunk = true;
      }
      continue;
    }
    if (line.startsWith("@@")) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  flush();
  return result;
}

export function fileLineStats(
  file: GitCommitFile,
  patch: string,
): { additions: number; deletions: number; binary: boolean } | null {
  if (file.binary) return { additions: 0, deletions: 0, binary: true };
  if (typeof file.additions === "number" || typeof file.deletions === "number") {
    return { additions: file.additions ?? 0, deletions: file.deletions ?? 0, binary: false };
  }
  const section = patchForFile(patch, file.path);
  if (!section) return null;
  const counts = patchLineStats(section);
  return { ...counts, binary: false };
}

/** Suggested `.patch` filename for one or more commits ordered oldest-first. */
export function suggestedPatchFileName(commits: GitCommit[]): string {
  if (commits.length === 0) return "changes.patch";
  if (commits.length === 1) {
    const commit = commits[0];
    const slug = commit.subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return slug ? `${commit.short}-${slug}.patch` : `${commit.short}.patch`;
  }
  const first = commits[0];
  const last = commits[commits.length - 1];
  return `${first.short}..${last.short}-${commits.length}-commits.patch`;
}

const LANE_TOKENS = [
  "group-green",
  "group-blue",
  "group-purple",
  "group-orange",
  "group-pink",
  "group-cyan",
  "group-red",
  "group-yellow",
] as const;

export function laneColor(lane: number) {
  return token(LANE_TOKENS[lane % LANE_TOKENS.length]);
}

export function drawGraph(
  cx: CanvasContext,
  size: { width: number; height: number },
  row: GraphRow,
  lanes = 1,
  connections = true,
  nodeY?: number,
) {
  const mid = nodeY ?? size.height / 2;
  const gap = Math.min(LANE_GAP, (size.width - GRAPH_LEFT - 10) / Math.max(1, lanes - 1));
  const x = (lane: number) => GRAPH_LEFT + (connections ? lane : 0) * gap;
  const line = (lane: number, from: number, to: number, color: string) => {
    cx.beginPath();
    cx.moveTo(x(lane), from);
    cx.lineTo(x(lane), to);
    cx.strokeStyle = color;
    cx.stroke();
  };
  cx.lineWidth = 1.5;
  cx.lineCap = "round";
  cx.lineJoin = "round";
  if (connections) {
    for (const lane of row.through) line(lane, 0, size.height, laneColor(lane));
    if (row.incoming) line(row.lane, 0, mid, laneColor(row.lane));
    for (const edge of row.edges) {
      if (edge.to === row.lane) {
        line(edge.to, mid, size.height, laneColor(edge.to));
        continue;
      }
      cx.beginPath();
      cx.moveTo(x(row.lane), mid);
      cx.bezierCurveTo(
        x(row.lane), mid + (size.height - mid) * 0.35,
        x(edge.to), size.height - (size.height - mid) * 0.35,
        x(edge.to), size.height,
      );
      cx.strokeStyle = laneColor(edge.to);
      cx.stroke();
    }
  }
  cx.beginPath();
  cx.arc(x(row.lane), mid, gap < 7 ? 2 : 3.5, 0, Math.PI * 2);
  cx.fillStyle = laneColor(row.lane);
  cx.fill();
}

export function RefChip(props: { label: string; kind?: GitBranch["kind"]; compact?: boolean }) {
  const color = () => refColor(props.label, props.kind);
  return <View class={`min-w-0 shrink rounded-(--radius-tab) border px-1 ${props.compact ? "max-w-(--width-git-ref)" : "max-w-(--width-git-ref-detail)"}`}
    tooltip={<RefHint label={props.label} />} accessibilityLabel={props.label} style={{ borderColor: color() }}>
    <Text class="min-w-0" style={{
      fontFamily: monoFont(),
      fontSize: token("text-caption"),
      lineHeight: token("leading-caption"),
      color: color(),
      numberOfLines: 1,
      textOverflow: "ellipsis-middle",
    }}>{shortRef(props.label)}</Text>
  </View>;
}

/** Branches, worktrees, commit lanes and the selected commit's patch for one group. */
export type HistoryProps = {
  session?: RepositorySession;
  root?: () => string;
  refreshTick?: () => number;
  active?: () => boolean;
  rescan?: () => void;
  onCommitChosen?: (oid: string) => void;
  onOpenHistoryTab?: () => void;
  onMutated?: () => void;
  workspace: Workspace;
  git: GitTransport;
  preview: boolean;
  notify: NotifyFn;
};
