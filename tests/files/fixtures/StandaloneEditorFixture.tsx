import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import type { FilesTransport, FileText } from "../../../ui/files/types";
import { createWorkspace } from "../../../ui/workspace/state";

mount(() => {
  const store = createWorkspace();
  const content = signal<Record<string, string>>({
    "/tmp/notes.md": "# Hello\nLine two\n\nSee [Guide](./guide.md#details)\n",
    "/tmp/guide.md": "# Guide\n\n" + Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1}\n`).join("\n") + "\n## Details\n\nReached details.\n",
    "/etc/hosts": "127.0.0.1 localhost\n",
  });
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
  let stamp = 10;
  const files: FilesTransport = {
    list: async () => ({ entries: [], truncated: false }),
    read: async () => ({ text: "", binary: false, truncated: false, lossy: false, bytes: 0, modifiedMs: 0 }),
    readAbsolute: async (path): Promise<FileText> => {
      const value = content()[path];
      if (value == null) throw new Error("The file is unavailable.");
      return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: stamp };
    },
    save: async (_root, _path, text) => ({ text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: ++stamp }),
    saveAbsolute: async (path, text) => {
      content.update((all) => ({ ...all, [path]: text }));
      return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: ++stamp };
    },
    absolute: async (_root, path) => path,
    terminalDirectory: async () => "/tmp",
    reveal: async () => {},
    revealAbsolute: async () => {},
    openWithDefaultApp: async () => {},
    openWithDefaultAppAbsolute: async () => {},
    pickFile: async () => "/etc/hosts",
    trash: async () => {},
    fileWatchOpen: () => 1,
    fileWatchSet: async () => {},
    fileWatchNext: () => pendingChanges.length > 0
      ? Promise.resolve(pendingChanges.splice(0, pendingChanges.length))
      : new Promise<string[]>((resolve) => { waitNext = resolve; }),
    fileWatchClose: () => { waitNext?.([]); waitNext = null; },
  };
  store.openEditorFile("/tmp/notes.md", 2, 1);
  return <View class="absolute inset-0">
    <WorkspaceApp workspace={store} files={files} />
    <Button testID="standalone-external-update" class="absolute bottom-1 right-1 h-5 px-1 opacity-0"
      onPress={() => {
        stamp++;
        content.update((all) => ({ ...all, "/tmp/notes.md": "# Standalone live reload\n" }));
        emitChange("/tmp/notes.md");
      }}>Update</Button>
  </View>;
});
