import { mount, signal, View } from "nsh";
import { FilesWorkspace } from "../../../ui/files/FilesWorkspace";
import type { FileStat, FileText, FilesTransport } from "../../../ui/files/types";
import { Type } from "../../../ui/shared/type";
import { createWorkspace } from "../../../ui/workspace/state";

const badgeSvg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><rect width="60" height="20" fill="#2563eb"/></svg>');

const indexMarkdown = [
  "# Home",
  "",
  `Status: [![Build badge](${badgeSvg})](https://example.com/badge "Build status") and inline ![Inline icon](${badgeSvg})`,
  "",
  "- [Jump to bottom](#bottom-section)",
  "- [External docs](https://example.com/guide)",
  "- [Disallowed HTTP](http://example.com/plain)",
  "- [Escaping link](../outside.md)",
  "- [Missing doc](missing.md)",
  "- [Long section](long.md#section-30)",
  "- [Code line 3](notes.txt#L3)",
  "",
  "| Group | Criteria |",
  "| --- | --- |",
  "| Scope | [C03](#c03) · [C04](#c04) · [Custom ID](#custom-target) |",
  "",
  ...Array.from(
    { length: 28 },
    (_, i) => `## Filler ${i + 1}\n\nParagraph ${i + 1} to ensure the document scrolls past the viewport.\n`,
  ),
  '<a id="c03"></a>',
  "### C03 Detailed Criterion",
  "",
  "Criterion C03 details.",
  "",
  "| ID | Description |",
  "| --- | --- |",
  '| <a id="c04"></a>C04 | Criterion C04 table row. |',
  "",
  "### Custom Heading {#custom-target}",
  "",
  "## Bottom Section",
  "",
  "[Back to top](#)",
].join("\n");

const longMarkdown = Array.from(
  { length: 36 },
  (_, i) => `## Section ${i + 1}\n\nDetailed paragraph content for section ${i + 1} so scrolling is verifiable.\n`,
).join("\n");

const files = new Map<string, string>([
  ["index.md", indexMarkdown],
  ["long.md", longMarkdown],
  ["notes.txt", "line one\nline two\nline three\nline four\n"],
]);

function fileText(value: string): FileText {
  return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 1 };
}

mount(() => {
  const workspace = createWorkspace();
  workspace.linkSchemes.set("https, mailto");
  workspace.openFiles("termlevel");
  const notices = signal<string[]>([]);

  const transport: FilesTransport = {
    list: async (_root, directory) => directory === ""
      ? {
        entries: [
          { name: "index.md", kind: "file", hidden: false },
          { name: "long.md", kind: "file", hidden: false },
          { name: "notes.txt", kind: "file", hidden: false },
        ],
        truncated: false,
      }
      : { entries: [], truncated: false },
    stat: async (_root, path): Promise<FileStat> => {
      const value = files.get(path);
      return value !== undefined
        ? { exists: true, kind: "file", bytes: value.length, modifiedMs: 1, readonly: false }
        : { exists: false, kind: "other", bytes: 0, modifiedMs: 0, readonly: false };
    },
    read: async (_root, path) => {
      const value = files.get(path);
      if (value === undefined) throw new Error("Not found");
      return fileText(value);
    },
    save: async (_root, _path, value) => fileText(value),
    absolute: async (_root, path) => `/proj/${path}`,
    terminalDirectory: async () => "/proj",
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
  };

  return <View testID="markdown-links-fixture" class="absolute inset-0 flex-col">
    <View class="h-8 shrink-0 flex-row items-center px-2">
      <Type testID="link-notices" role="caption">{notices().join(" | ")}</Type>
    </View>
    <View class="min-h-0 flex-1">
      <FilesWorkspace workspace={workspace} files={transport}
        notify={(level, title, body) => notices.update((all) => [...all, `${level}:${title}:${body}`])} />
    </View>
  </View>;
});
