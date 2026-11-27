import { mount, signal } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import type { FilesTransport, FileText } from "../../../ui/files/types";
import { createWorkspace } from "../../../ui/workspace/state";

mount(() => {
  const store = createWorkspace();
  const content = signal<Record<string, string>>({
    "/tmp/notes.md": "# Hello\nLine two\n",
    "/etc/hosts": "127.0.0.1 localhost\n",
  });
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
  };
  store.openEditorFile("/tmp/notes.md", 2, 1);
  return <WorkspaceApp workspace={store} files={files} />;
});
