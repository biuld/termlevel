export interface MatchRange {
  start: number;
  end: number;
}

function isSeparator(ch: string): boolean {
  return ch === "/" || ch === "-" || ch === "_" || ch === "." || ch === " ";
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  const curr = text[index];
  if (isSeparator(prev)) return true;
  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
}

function mergeRanges(indices: readonly number[]): MatchRange[] {
  const ranges: MatchRange[] = [];
  for (const idx of indices) {
    const prev = ranges[ranges.length - 1];
    if (prev && prev.end === idx) prev.end = idx + 1;
    else ranges.push({ start: idx, end: idx + 1 });
  }
  return ranges;
}

export function shiftRanges(ranges: readonly MatchRange[], offset: number): MatchRange[] {
  if (!offset) return ranges.map((r) => ({ ...r }));
  return ranges.map((r) => ({ start: r.start + offset, end: r.end + offset }));
}

export function normalizeRanges(ranges: readonly MatchRange[]): MatchRange[] {
  if (ranges.length <= 1) return ranges.map((r) => ({ ...r }));
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: MatchRange[] = [];
  for (const range of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && range.start <= prev.end) prev.end = Math.max(prev.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }
  return merged;
}

/** Smart fuzzy matcher returning ranked score + highlight ranges, or `null` when unmatched. */
export function scoreSmartMatch(text: string, query: string): { score: number; ranges: MatchRange[] } | null {
  if (!query) return { score: 0, ranges: [] };
  if (!text || query.length > text.length) return null;

  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();

  if (lowerText === lowerQuery) {
    return {
      score: text === query ? 1020 : 1000,
      ranges: [{ start: 0, end: text.length }],
    };
  }

  if (lowerText.startsWith(lowerQuery)) {
    const caseBonus = text.startsWith(query) ? 10 : 0;
    return {
      score: 880 + caseBonus - Math.min(80, text.length - query.length),
      ranges: [{ start: 0, end: query.length }],
    };
  }

  // Contiguous substring: prefer word/path boundaries and earlier matches.
  let bestSubIdx = -1;
  let bestSubScore = -1;
  let searchFrom = 0;
  while (searchFrom <= lowerText.length - lowerQuery.length) {
    const idx = lowerText.indexOf(lowerQuery, searchFrom);
    if (idx < 0) break;
    const boundary = isWordBoundary(text, idx);
    const afterSlash = idx === 0 || text[idx - 1] === "/";
    const base = afterSlash ? 800 : boundary ? 750 : 620;
    const penalty = Math.min(110, idx + Math.floor((text.length - query.length) * 0.5));
    const caseBonus = text.slice(idx, idx + query.length) === query ? 8 : 0;
    const score = base + caseBonus - penalty;
    if (score > bestSubScore) {
      bestSubScore = score;
      bestSubIdx = idx;
    }
    searchFrom = idx + 1;
  }
  if (bestSubIdx >= 0) {
    return {
      score: bestSubScore,
      ranges: [{ start: bestSubIdx, end: bestSubIdx + query.length }],
    };
  }

  // Ordered subsequence alignment (DP for bounded lengths, greedy fallback for very long paths).
  const n = lowerText.length;
  const m = lowerQuery.length;
  let matchedIndices: number[] | null = null;

  if (n <= 256 && m <= 48) {
    const NEG = -1_000_000;
    const dp = new Int32Array(m * n).fill(NEG);
    const prevIdx = new Int16Array(m * n).fill(-1);

    for (let j = 0; j < n; j++) {
      if (lowerText[j] !== lowerQuery[0]) continue;
      const startBonus = j === 0 || text[j - 1] === "/" ? 26 : isWordBoundary(text, j) ? 16 : 0;
      const caseBonus = text[j] === query[0] ? 2 : 0;
      dp[j] = 10 + startBonus + caseBonus - Math.min(20, j);
    }

    for (let i = 1; i < m; i++) {
      const row = i * n;
      const prevRow = (i - 1) * n;
      let bestPrevScore = NEG;
      let bestPrevJ = -1;
      for (let j = i; j < n; j++) {
        if (j >= 2 && dp[prevRow + j - 2] > NEG / 2) {
          const cand = dp[prevRow + j - 2];
          if (cand > bestPrevScore) {
            bestPrevScore = cand;
            bestPrevJ = j - 2;
          }
        }
        if (lowerText[j] !== lowerQuery[i]) continue;
        const boundaryBonus = text[j - 1] === "/" ? 24 : isWordBoundary(text, j) ? 16 : 0;
        const caseBonus = text[j] === query[i] ? 2 : 0;

        let best = NEG;
        let chosenPrev = -1;
        const consec = dp[prevRow + j - 1];
        if (consec > NEG / 2) {
          best = consec + 18 + boundaryBonus + caseBonus;
          chosenPrev = j - 1;
        }
        if (bestPrevJ >= 0) {
          const gap = j - bestPrevJ - 1;
          const gapped = bestPrevScore + 6 + boundaryBonus + caseBonus - Math.min(24, gap * 2);
          if (gapped > best) {
            best = gapped;
            chosenPrev = bestPrevJ;
          }
        }
        if (best > NEG / 2) {
          dp[row + j] = best;
          prevIdx[row + j] = chosenPrev;
        }
      }
    }

    let endJ = -1;
    let bestFinal = NEG;
    const lastRow = (m - 1) * n;
    for (let j = m - 1; j < n; j++) {
      if (dp[lastRow + j] > bestFinal) {
        bestFinal = dp[lastRow + j];
        endJ = j;
      }
    }
    if (endJ < 0) return null;

    const seq = new Array<number>(m);
    let curJ = endJ;
    for (let i = m - 1; i >= 0; i--) {
      seq[i] = curJ;
      curJ = prevIdx[i * n + curJ];
    }
    matchedIndices = seq;
  } else {
    const seq: number[] = [];
    let qi = 0;
    for (let j = 0; j < n && qi < m; j++) {
      if (lowerText[j] === lowerQuery[qi]) {
        seq.push(j);
        qi++;
      }
    }
    if (qi < m) return null;
    matchedIndices = seq;
  }

  let consecutive = 0;
  let boundaries = 0;
  let slashBoundaries = 0;
  for (let i = 0; i < matchedIndices.length; i++) {
    const idx = matchedIndices[i];
    if (i > 0 && idx === matchedIndices[i - 1] + 1) consecutive++;
    if (idx === 0 || text[idx - 1] === "/") slashBoundaries++;
    else if (isWordBoundary(text, idx)) boundaries++;
  }

  // Reject random scattered coincidences on 2+ character queries with zero structure.
  if (m >= 2 && consecutive === 0 && boundaries === 0 && slashBoundaries === 0) {
    return null;
  }

  const span = matchedIndices[matchedIndices.length - 1] - matchedIndices[0] + 1;
  const rawScore = 320
    + consecutive * 22
    + slashBoundaries * 24
    + boundaries * 16
    - Math.min(120, (span - m) * 4)
    - Math.min(40, text.length - m);
  return {
    score: Math.max(180, Math.min(560, rawScore)),
    ranges: mergeRanges(matchedIndices),
  };
}
