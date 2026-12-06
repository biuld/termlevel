import { normalizeToLf } from "./buffer-store/eol";

type EditOp = { kind: "eq" | "del" | "add"; line: string };

const MAX_DP_CELLS = 2_000_000;

function splitLines(text: string): string[] {
  const lf = normalizeToLf(text);
  if (lf.length === 0) return [];
  const lines = lf.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function diffLines(oldLines: readonly string[], newLines: readonly string[]): EditOp[] {
  // Trim common prefix and suffix first so large files with localized edits stay fast.
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  const ops: EditOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ kind: "eq", line: oldLines[i] });

  if (midOld.length === 0) {
    for (const line of midNew) ops.push({ kind: "add", line });
  } else if (midNew.length === 0) {
    for (const line of midOld) ops.push({ kind: "del", line });
  } else if (midOld.length * midNew.length > MAX_DP_CELLS) {
    for (const line of midOld) ops.push({ kind: "del", line });
    for (const line of midNew) ops.push({ kind: "add", line });
  } else {
    const n = midOld.length;
    const m = midNew.length;
    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      const row = i * width;
      const nextRow = (i + 1) * width;
      for (let j = m - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midOld[i] === midNew[j]) {
        ops.push({ kind: "eq", line: midOld[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        ops.push({ kind: "del", line: midOld[i] });
        i++;
      } else {
        ops.push({ kind: "add", line: midNew[j] });
        j++;
      }
    }
    while (i < n) { ops.push({ kind: "del", line: midOld[i++] }); }
    while (j < m) { ops.push({ kind: "add", line: midNew[j++] }); }
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
    ops.push({ kind: "eq", line: oldLines[i] });
  }
  return ops;
}

/**
 * Generates a standard unified diff patch (`disk` -> `local`) consumable by NSH `DiffView`,
 * without requiring Git or shell access. Returns an empty string when texts match.
 */
export function buildUnifiedDiff(path: string, diskText: string, localText: string, contextLines = 3): string {
  const oldLines = splitLines(diskText);
  const newLines = splitLines(localText);
  const ops = diffLines(oldLines, newLines);
  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].kind !== "eq") changedIndices.push(idx);
  }
  if (changedIndices.length === 0) return "";

  // Group nearby changes into unified diff hunks.
  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length, idx + contextLines + 1);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const label = path || "file";
  const out: string[] = [
    `diff --git a/${label} b/${label}`,
    `--- a/${label}`,
    `+++ b/${label}`,
  ];

  // Track 1-based line numbers across ops.
  const oldPos = new Int32Array(ops.length + 1);
  const newPos = new Int32Array(ops.length + 1);
  let oldLine = 1;
  let newLine = 1;
  for (let idx = 0; idx < ops.length; idx++) {
    oldPos[idx] = oldLine;
    newPos[idx] = newLine;
    if (ops[idx].kind !== "add") oldLine++;
    if (ops[idx].kind !== "del") newLine++;
  }
  oldPos[ops.length] = oldLine;
  newPos[ops.length] = newLine;

  for (const range of ranges) {
    const oldStart = oldPos[range.start];
    const newStart = newPos[range.start];
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];
    for (let idx = range.start; idx < range.end; idx++) {
      const op = ops[idx];
      if (op.kind === "eq") {
        oldCount++;
        newCount++;
        body.push(` ${op.line}`);
      } else if (op.kind === "del") {
        oldCount++;
        body.push(`-${op.line}`);
      } else {
        newCount++;
        body.push(`+${op.line}`);
      }
    }
    const headerOld = oldCount === 0 ? `${Math.max(0, oldStart - 1)},0` : `${oldStart},${oldCount}`;
    const headerNew = newCount === 0 ? `${Math.max(0, newStart - 1)},0` : `${newStart},${newCount}`;
    out.push(`@@ -${headerOld} +${headerNew} @@`);
    out.push(...body);
  }

  return `${out.join("\n")}\n`;
}
