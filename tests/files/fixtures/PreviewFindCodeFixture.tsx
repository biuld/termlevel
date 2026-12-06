import { mount, signal, View } from "nsh";
import { createEditorFind, EditorFindBar, type PreviewFindTarget } from "../../../ui/files/editor/EditorFindBar";
import { FilePreview } from "../../../ui/files/FilePreview";

const markdown = [
  "Split oversized Rust modules into a directory with `mod.rs`, and TypeScript with `index.ts`.",
  "",
  "Press <kbd>mod.rs</kbd> or plain mod.rs text.",
].join("\n");

mount(() => {
  const find = createEditorFind();
  const previewTarget = signal<PreviewFindTarget | null>(null);
  find.open.set(true);
  return <View class="relative h-full min-h-0 flex-col bg-terminal-background">
    <FilePreview
      kind="markdown"
      filePath="AGENTS.md"
      url="file:///AGENTS.md"
      text={markdown}
      find={find}
      onRegisterFindTarget={(target) => previewTarget.set(target)} />
    <EditorFindBar
      state={find}
      panelId="preview"
      editor={() => null}
      previewTarget={previewTarget}
      readOnly={() => true}
      paneWidth={() => 1100} />
  </View>;
});
