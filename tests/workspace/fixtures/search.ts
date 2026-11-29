import type { FilesTransport } from "../../../ui/files/types";
import type { SearchMatch, SearchTransport } from "../../../ui/search/types";

const main = { name: "main.ts", kind: "file", hidden: false, bytes: 50 };
const other = { name: "other.ts", kind: "file", hidden: false, bytes: 7 };
const source = { name: "src", kind: "directory", hidden: false };

const hits: SearchMatch[] = [
  { path: "src/main.ts", line: 2, column: 7, text: "const needle = 2;", ranges: [{ start: 6, end: 12 }] },
  { path: "src/other.ts", line: 1, column: 1, text: "needle", ranges: [{ start: 0, end: 6 }] },
];

/** Files for the search fixture: one folder with two text files. */
export const filesFixture: FilesTransport = {
  list: async (_root, directory) => {
    if (directory === "") {
      return { entries: [source, { name: "README.md", kind: "file", hidden: false, bytes: 7 }], truncated: false };
    }
    if (directory === "src") return { entries: [main, other], truncated: false };
    return { entries: [], truncated: false };
  },
  read: async (_root, path) => ({
    text: path.endsWith("main.ts")
      ? "const one = 1;\nconst needle = 2;\nconst three = 3;\n"
      : "needle\n",
    binary: false,
    truncated: false,
    lossy: false,
    bytes: 50,
    modifiedMs: 1,
  }),
  save: async (_root, _path, text) => ({
    text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 2,
  }),
  absolute: async (_root, path) => `/proj/${path}`,
  relative: async (_root, absolute) => {
    if (!absolute.startsWith("/proj/")) throw new Error("outside");
    return absolute.slice("/proj/".length);
  },
  terminalDirectory: async () => "/proj",
  reveal: async () => {},
  openWithDefaultApp: async () => {},
  trash: async () => {},
};

/** Search fixture: case-sensitive mode keeps only the first hit. */
export const searchFixture: SearchTransport = {
  query: async (_root, query, options) => {
    if (!query.toLowerCase().includes("needle")) {
      return { matches: [], files: 0, truncated: false, timedOut: false };
    }
    return options.caseSensitive
      ? { matches: [hits[0]], files: 1, truncated: false, timedOut: false }
      : { matches: hits, files: 2, truncated: false, timedOut: false };
  },
  queryPaths: async (_root, query, options) => {
    const q = query.trim().toLowerCase();
    if (q === "truncated-case" || q === "main.ts") {
      return { matches: [], scanned: 100_000, truncated: true, timedOut: false };
    }
    const candidates: Array<{ path: string; isDir: boolean }> = [
      { path: "src", isDir: true },
      { path: "src/main.ts", isDir: false },
      { path: "src/other.ts", isDir: false },
      { path: "README.md", isDir: false },
    ];
    const matches = candidates
      .filter((item) => (options.includeDirs || !item.isDir) && item.path.toLowerCase().includes(q))
      .map((item, idx) => {
        const start = item.path.toLowerCase().indexOf(q);
        return {
          path: item.path,
          score: 700 - idx,
          ranges: [{ start, end: start + q.length }],
          isDir: item.isDir,
        };
      });
    return { matches, scanned: candidates.length, truncated: false, timedOut: false };
  },
  queryPathsStream: (_root, query, options, handlers) => {
    const q = query.trim().toLowerCase();
    if (q === "streaming-stop") {
      const timer = setTimeout(() => {
        handlers.onChunk({
          matches: [{
            path: "src/main.ts",
            score: 960,
            ranges: [{ start: 4, end: 8 }],
            isDir: false,
          }],
          scanned: 1200,
          done: false,
          truncated: false,
          timedOut: false,
        });
      }, 20);
      return { cancel: () => clearTimeout(timer) };
    }
    let cancelled = false;
    void searchFixture.queryPaths!(_root, query, options).then((res) => {
      if (!cancelled) handlers.onChunk({ ...res, done: true });
    });
    return { cancel: () => { cancelled = true; } };
  },
};
