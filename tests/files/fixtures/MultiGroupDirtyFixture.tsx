import { mount } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import type { FilesTransport } from "../../../ui/files/types";
import { createWorkspace } from "../../../ui/workspace/state";

function makeFilesTransport(): FilesTransport {
  const contents = new Map<string, string>([
    ["/proj/a/readme.md", "group a\n"],
    ["/proj/b/readme.md", "group b\n"],
  ]);
  return {
    list: async (_root, relative) => ({
      entries: relative ? [] : [{ name: "readme.md", path: "readme.md", kind: "file", hidden: false, size: 8 }],
      truncated: false,
    }),
    read: async (root, relative) => {
      const text = contents.get(`${root}/${relative}`) ?? "";
      return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 1 };
    },
    save: async (root, relative, value) => {
      contents.set(`${root}/${relative}`, value);
      return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 2 };
    },
    absolute: async (root, relative) => `${root}/${relative}`,
    relative: async (root, absolute) => (absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute),
    terminalDirectory: async (root) => root,
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
  };
}

const store = createWorkspace();
store.patchGroup("termlevel", { cwd: "/proj/a" });
const secondGroup = store.addGroup("/proj/b");
store.patchGroup(secondGroup, { title: "Second" });
store.openFiles("termlevel");
store.openFilesTab("termlevel", "readme.md");
store.openFiles(secondGroup);
store.openFilesTab(secondGroup, "readme.md");

mount(() => <WorkspaceApp workspace={store} files={makeFilesTransport()} />);
