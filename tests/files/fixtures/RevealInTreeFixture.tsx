import { mount, View } from "nsh";
import { Button } from "nsh/base";
import { FilesWorkspace } from "../../../ui/files/FilesWorkspace";
import type { DirectoryListing, FileText, FilesTransport } from "../../../ui/files/types";
import { Type } from "../../../ui/shared/type";
import { createWorkspace } from "../../../ui/workspace/state";

function fileText(value: string): FileText {
  return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 1 };
}

const upperDirs = Array.from({ length: 24 }, (_, index) => ({
  name: `dir-${String(index + 1).padStart(2, "0")}`,
  kind: "directory" as const,
  hidden: false,
}));

const lowerDirs = Array.from({ length: 24 }, (_, index) => ({
  name: `dir-${String(index + 25).padStart(2, "0")}`,
  kind: "directory" as const,
  hidden: false,
}));

const deepSegments = Array.from({ length: 12 }, (_, i) => `level-${String(i + 1).padStart(2, "0")}`);
const deepFilePath = `${deepSegments.join("/")}/very-deep-component.tsx`;
const deepListings: Record<string, DirectoryListing> = {};
for (let i = 0; i < deepSegments.length; i++) {
  const dir = deepSegments.slice(0, i + 1).join("/");
  deepListings[dir] = i + 1 < deepSegments.length
    ? { entries: [{ name: deepSegments[i + 1], kind: "directory", hidden: false }], truncated: false }
    : { entries: [{ name: "very-deep-component.tsx", kind: "file", hidden: false }], truncated: false };
}

const listings: Record<string, DirectoryListing> = {
  "": {
    entries: [
      { name: ".hidden", kind: "directory", hidden: true },
      { name: "a", kind: "directory", hidden: false },
      { name: deepSegments[0], kind: "directory", hidden: false },
      ...upperDirs,
      { name: "m", kind: "directory", hidden: false },
      ...lowerDirs,
      { name: "z", kind: "directory", hidden: false },
      { name: "root.ts", kind: "file", hidden: false },
    ],
    truncated: false,
  },
  ...deepListings,
  ".hidden": {
    entries: [{ name: "secret.ts", kind: "file", hidden: false }],
    truncated: false,
  },
  a: {
    entries: [{ name: "b", kind: "directory", hidden: false }],
    truncated: false,
  },
  "a/b": {
    entries: [
      { name: "deep.ts", kind: "file", hidden: false },
      { name: "sibling.ts", kind: "file", hidden: false },
    ],
    truncated: false,
  },
  m: {
    entries: [{ name: "mid.ts", kind: "file", hidden: false }],
    truncated: false,
  },
  z: {
    entries: [{ name: "last.ts", kind: "file", hidden: false }],
    truncated: false,
  },
};

mount(() => {
  const workspace = createWorkspace();
  workspace.openFiles("termlevel");
  workspace.openFilesTab("termlevel", "root.ts");
  workspace.openFilesTab("termlevel", "a/b/deep.ts");
  workspace.openFilesTab("termlevel", deepFilePath);
  workspace.openFilesTab("termlevel", ".hidden/secret.ts");
  workspace.openFilesTab("termlevel", "m/mid.ts");
  workspace.openFilesTab("termlevel", "z/last.ts");
  // Start on root.ts with all folders collapsed.
  workspace.patchFiles("termlevel", { selected: "root.ts", expanded: [] });

  const transport: FilesTransport = {
    list: async (_root, directory) => listings[directory] ?? { entries: [], truncated: false },
    read: async (_root, path) => fileText(`content of ${path}`),
    save: async (_root, _path, value) => fileText(value),
    absolute: async (_root, path) => `/proj/${path}`,
    terminalDirectory: async (_root, path) => path.includes("/") ? `/proj/${path.slice(0, path.lastIndexOf("/"))}` : "/proj",
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
  };

  const state = () => workspace.files().termlevel;

  return <View testID="reveal-fixture" class="absolute inset-0 flex-col">
    <View class="h-10 shrink-0 flex-row items-center gap-2 px-2">
      <Button testID="toggle-auto-focus" class="h-8 px-2"
        onPress={() => workspace.settings.autoFocusActiveFile.update((v) => !v)}>Toggle auto</Button>
      <Button testID="collapse-all" class="h-8 px-2"
        onPress={() => workspace.patchFiles("termlevel", { expanded: [] })}>Collapse all</Button>
      <Button testID="mode-changes" class="h-8 px-2"
        onPress={() => workspace.setFilesMode("termlevel", "changes")}>Mode changes</Button>
      <Button testID="reveal-last" class="h-8 px-2"
        onPress={() => workspace.revealFileInGroup("termlevel", "z/last.ts")}>Reveal last</Button>
      <Type testID="auto-state" role="caption">{workspace.settings.autoFocusActiveFile() ? "auto:on" : "auto:off"}</Type>
      <Type testID="expanded-state" role="caption">{(state()?.expanded ?? []).join(",")}</Type>
      <Type testID="hidden-state" role="caption">{workspace.settings.showHiddenFiles() ? "hidden:on" : "hidden:off"}</Type>
    </View>
    <View class="min-h-0 flex-1">
      <FilesWorkspace workspace={workspace} files={transport} notify={() => {}} />
    </View>
  </View>;
});
