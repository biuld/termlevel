import { mount, View } from "nsh";
import { Editor, type EditorBlock } from "nsh/base";
import { monoFont } from "../../../ui/shared/fonts";
import { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns, type CodeLensItem } from "../../../ui/files/git-lens";

const SOURCE = [
  "impl Foo {",
  "    /// doc",
  "    pub fn bar() {}",
  "}",
].join("\n");

const sampleCommit = {
  oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  short: "aaaaaaa",
  author: "Alice",
  email: "alice@example.com",
  authorTime: Math.floor(Date.now() / 1000) - 3600,
  summary: "Initial commit",
  uncommitted: false,
};

const items: CodeLensItem[] = [
  {
    id: "lens-0",
    line: 0,
    symbolName: "Foo",
    kind: "impl",
    summary: { latest: sampleCommit, authorCount: 1, commitCount: 1, uncommittedLines: 0 },
  },
  {
    id: "lens-1",
    line: 1,
    symbolName: "bar",
    kind: "method",
    summary: { latest: sampleCommit, authorCount: 1, commitCount: 1, uncommittedLines: 0 },
  },
];

const blocks: EditorBlock[] = items.map((item) => ({
  id: item.id,
  line: item.line,
  placement: "above",
  height: CODE_LENS_BLOCK_HEIGHT,
}));

mount(() => <View class="h-full w-full flex-col">
  <Editor
    testID="codelens-editor"
    class="min-h-0 flex-1"
    defaultValue={SOURCE}
    language="rs"
    fontFamily={monoFont()}
    fontSize={12}
    lineHeight={20}
    blocks={blocks}
    renderBlock={(block) => {
      const item = items.find((i) => i.id === block.id);
      if (!item) return <View />;
      return <CodeLensBlock
        item={item}
        indentColumns={() => lineIndentColumns(SOURCE, item.line, 4)}
        editorFontSize={() => 12}
        active={false}
        onPress={() => {}} />;
    }} />
</View>);
