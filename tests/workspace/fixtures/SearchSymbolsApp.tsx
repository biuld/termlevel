import { mount } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import type { FilesTransport } from "../../../ui/files/types";
import type { SearchTransport, SymbolMatch } from "../../../ui/search/types";
import { PreviewTerminal } from "./preview/Terminal";

const FILE_BODIES: Record<string, string> = {
  "src/auth/token.ts": "export function verifyToken(raw: string): boolean {\n  return raw.length > 0;\n}\n",
  "src/engine.ts": "export class SymbolEngine {\n  resolveTarget() { return true; }\n}\n",
};

const SYMBOLS: SymbolMatch[] = [
  {
    name: "verifyToken",
    kind: "function",
    path: "src/auth/token.ts",
    line: 1,
    column: 17,
    endColumn: 28,
    container: "",
    score: 980,
    ranges: [{ start: 0, end: 11 }],
  },
  {
    name: "SymbolEngine",
    kind: "class",
    path: "src/engine.ts",
    line: 1,
    column: 14,
    endColumn: 26,
    container: "",
    score: 960,
    ranges: [{ start: 0, end: 12 }],
  },
  {
    name: "resolveTarget",
    kind: "method",
    path: "src/engine.ts",
    line: 2,
    column: 3,
    endColumn: 16,
    container: "SymbolEngine",
    score: 880,
    ranges: [{ start: 0, end: 7 }],
  },
];

const files: FilesTransport = {
  list: async (_root, directory) => ({
    entries: directory === ""
      ? [{ name: "src", kind: "directory", hidden: false }]
      : directory === "src"
        ? [{ name: "engine.ts", kind: "file", hidden: false }, { name: "auth", kind: "directory", hidden: false }]
        : [{ name: "token.ts", kind: "file", hidden: false }],
    truncated: false,
  }),
  read: async (_root, path) => {
    const text = FILE_BODIES[path] ?? "";
    return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 1 };
  },
  save: async (_root, _path, text) => ({ text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 2 }),
  absolute: async (root, path) => `${root}/${path}`,
  relative: async (root, absolute) => absolute.replace(`${root}/`, ""),
  terminalDirectory: async (root) => root,
  reveal: async () => {},
  openWithDefaultApp: async () => {},
  trash: async () => {},
};

const search: SearchTransport = {
  query: async () => ({ matches: [], files: 0, truncated: false, timedOut: false }),
  queryPaths: async () => ({ matches: [], scanned: 2, truncated: false, timedOut: false }),
  querySymbolsStream: (_root, query, _options, handlers) => {
    const lower = query.trim().toLowerCase();
    const timer = setTimeout(() => {
      const matches = SYMBOLS.filter((s) => s.name.toLowerCase().includes(lower));
      handlers.onChunk({ matches, scanned: 2, done: true, truncated: false, timedOut: false });
    }, 5);
    return { cancel: () => clearTimeout(timer) };
  },
};

mount(() => <WorkspaceApp files={files} search={search} previewSurface={PreviewTerminal} />);
