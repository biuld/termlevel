import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { FilesWorkspace } from "../../../ui/files/FilesWorkspace";
import type { FileText, FilesTransport } from "../../../ui/files/types";
import { Type } from "../../../ui/shared/type";
import { createWorkspace } from "../../../ui/workspace/state";

const longMarkdown = Array.from(
  { length: 40 },
  (_, index) => `## Section ${index + 1}\n\nParagraph content for section ${index + 1} with enough lines to make the preview scroll smoothly.\n`,
).join("\n");

const text = new Map<string, string>([
  ["readme.md", "hello"],
  ["long.md", longMarkdown],
  ["notes.txt", "notes"],
  ["page.html", "<h1>Page title</h1>"],
  ["drawing.svg", "<svg></svg>"],
  ["diagram.mmd", "flowchart LR\n  Start[Start] --> Done[Done]\n"],
]);

function fileText(path: string, value: string, modifiedMs = 1): FileText {
  return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs };
}

mount(() => {
  const workspace = createWorkspace();
  const calls = signal<string[]>([]);
  const previewCalls = signal<string[]>([]);
  const pendingChanges: string[] = [];
  let waitNext: ((paths: string[]) => void) | null = null;
  const emitChange = (path: string) => {
    if (waitNext) {
      const resolve = waitNext;
      waitNext = null;
      resolve([path]);
    } else {
      pendingChanges.push(path);
    }
  };
  let revision = 1;
  workspace.openFiles("termlevel");
  const transport: FilesTransport = {
    list: async (_root, directory) => directory === ""
      ? { entries: [
        { name: "notes.txt", kind: "file", hidden: false },
        { name: "readme.md", kind: "file", hidden: false },
        { name: "long.md", kind: "file", hidden: false },
        { name: "photo.png", kind: "file", hidden: false },
        { name: "page.html", kind: "file", hidden: false },
        { name: "drawing.svg", kind: "file", hidden: false },
        { name: "diagram.mmd", kind: "file", hidden: false },
        { name: "movie.mp4", kind: "file", hidden: false },
        { name: "song.mp3", kind: "file", hidden: false },
        { name: "report.pdf", kind: "file", hidden: false },
      ], truncated: false }
      : { entries: [], truncated: false },
    read: async (_root, path) => path.endsWith(".pdf")
      ? { ...fileText(path, ""), binary: true }
      : fileText(path, text.get(path) ?? "", revision),
    previewUrl: async (_root, path) => {
      previewCalls.update((all) => [...all, path]);
      if (path === "missing.png") throw new Error("Not found");
      if (path.endsWith(".png")) {
        return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP8z8AARAwMDAwAAgQBAf9zX1kAAAAASUVORK5CYII=";
      }
      if (path.endsWith(".svg")) {
        return `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"></svg>')}`;
      }
      return `file:///proj/${path}`;
    },
    save: async (_root, path, value) => {
      text.set(path, value);
      revision++;
      calls.update((all) => [...all, `save:${path}:${value}`]);
      return fileText(path, value, revision);
    },
    absolute: async (_root, path) => `/proj/${path}`,
    terminalDirectory: async (_root, path) => path.includes("/") ? `/proj/${path.slice(0, path.lastIndexOf("/"))}` : "/proj",
    reveal: async (_root, path) => { calls.update((all) => [...all, `reveal:${path}`]); },
    openWithDefaultApp: async (_root, path) => { calls.update((all) => [...all, `open:${path}`]); },
    trash: async (_root, path) => { calls.update((all) => [...all, `trash:${path}`]); },
    fileWatchOpen: () => 1,
    fileWatchSet: async () => {},
    fileWatchNext: () => pendingChanges.length > 0
      ? Promise.resolve(pendingChanges.splice(0, pendingChanges.length))
      : new Promise<string[]>((resolve) => { waitNext = resolve; }),
    fileWatchClose: () => { waitNext?.([]); waitNext = null; },
  };
  return <View testID="files-fixture" class="absolute inset-0 flex-col">
    <View class="h-10 shrink-0 flex-row items-center gap-2 px-2">
      <Button testID="close-files" class="h-8 px-2" onPress={() => workspace.closeFiles("termlevel")}>Close files</Button>
      <Button testID="show-terminal" class="h-8 px-2" onPress={() => workspace.select("prototype")}>Show terminal</Button>
      <Button testID="reopen-files" class="h-8 px-2" onPress={() => workspace.openFiles("termlevel")}>Reopen files</Button>
      <Button testID="external-update-readme" class="h-8 px-2" onPress={() => {
        text.set("readme.md", "# Live disk update");
        revision++;
        emitChange("readme.md");
      }}>Update readme</Button>
      <Type testID="file-calls" role="caption">{calls().join(" ")}</Type>
      <Type testID="file-preview-calls" role="caption">{previewCalls().join(" ")}</Type>
    </View>
    <View class="min-h-0 flex-1">
      <If when={workspace.filesShowing()}>
        <FilesWorkspace workspace={workspace} files={transport} notify={() => {}} />
      </If>
    </View>
  </View>;
});
