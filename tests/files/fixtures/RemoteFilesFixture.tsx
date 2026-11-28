import { mount, signal, View } from "nsh";
import { FilesWorkspace } from "../../../ui/files/FilesWorkspace";
import type { FileText, FilesTransport } from "../../../ui/files/types";
import { Type } from "../../../ui/shared/type";
import { createWorkspace } from "../../../ui/workspace/state";

function fileText(value: string, modifiedMs = 1): FileText {
  return { text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs };
}

mount(() => {
  const workspace = createWorkspace();
  const groupId = workspace.addGroup("/remote/app", "mac-studio");
  workspace.openFiles(groupId);
  const saved = signal("");
  let revision = 1;
  const text = new Map<string, string>([["readme.txt", "hello remote"]]);

  const transport: FilesTransport = {
    remote: true,
    list: async (_root, directory) => directory === ""
      ? {
        entries: [
          { name: "readme.txt", kind: "file", hidden: false },
          { name: "photo.png", kind: "file", hidden: false },
          { name: "archive.bin", kind: "file", hidden: false },
        ],
        truncated: false,
      }
      : { entries: [], truncated: false },
    read: async (_root, path) => path.endsWith(".bin")
      ? { ...fileText(""), binary: true }
      : fileText(text.get(path) ?? "", revision),
    save: async (_root, path, value) => {
      text.set(path, value);
      revision++;
      saved.set(`${path}:${value}`);
      return fileText(value, revision);
    },
    previewUrl: async (_root, path) => {
      if (path.endsWith(".png")) {
        return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP8z8AARAwMDAwAAgQBAf9zX1kAAAAASUVORK5CYII=";
      }
      throw new Error("Unsupported preview");
    },
    absolute: async (_root, path) => `/remote/app/${path}`,
    terminalDirectory: async () => "/remote/app",
    reveal: async () => { throw new Error("Not available for remote hosts."); },
    openWithDefaultApp: async () => { throw new Error("Not available for remote hosts."); },
    trash: async () => { throw new Error("Not available for remote hosts."); },
  };

  return <View class="flex-1 flex-col bg-chrome">
    <View class="min-h-0 flex-1">
      <FilesWorkspace workspace={workspace} files={transport} notify={() => {}} />
    </View>
    <Type testID="remote-saved" role="caption">{saved()}</Type>
  </View>;
});
