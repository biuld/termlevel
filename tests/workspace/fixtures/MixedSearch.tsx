import { cleanup, keymap, mount, signal, Text, View } from "nsh";
import { SearchPanel } from "../../../ui/search/SearchPanel";
import type { OutputTransport, SearchTransport, TerminalHit } from "../../../ui/search/types";

const files: SearchTransport = {
  query: async () => ({
    matches: [{ path: "src/client.ts", line: 42, column: 7,
      text: "const timeout = 5000;", ranges: [{ start: 6, end: 13 }] }],
    files: 1, truncated: false, timedOut: false,
  }),
};
mount(() => {
  const terminal: TerminalHit = {
    id: "repro", title: "timeout repro", group: "Demo", cwd: "~/demo", groupColor: "orange",
    status: { state: "working", label: "Working", pendingCount: 0 },
  };
  const server: TerminalHit = { ...terminal, id: "api", title: "API server" };
  let publish: (() => void) | undefined;
  let released = false;
  const unbind = keymap.bind("mod+shift+y", () => {
    released = true;
    publish?.();
  }, { when: "always" });
  cleanup(unbind);
  const output: OutputTransport = {
    query: () => new Promise(resolve => {
      publish = () => resolve({
        matches: [{ id: "output-42", sessionId: server.id, text: "Request timeout after 5000ms",
          ranges: [{ start: 8, end: 15 }] }],
        partial: false,
      });
      if (released) publish();
    }),
    cancel: () => {},
    open: async () => {},
  };
  const width = signal(820);
  const height = signal(600);
  const opened = signal("");
  return <View class="flex-1 bg-background" onLayout={({ bounds }) => {
    width.set(bounds.size.width);
    height.set(bounds.size.height);
  }}>
    <Text>{opened()}</Text>
    <If when={!opened()}>
      <SearchPanel groupId="demo" root="/demo" groupTitle="Demo"
        transport={files} output={output} indicator="bars" windowHeight={height()} windowWidth={width()}
        searchTerminals={() => [terminal]} describeTerminal={id => id === server.id ? server : undefined}
        close={() => opened.set("Closed")} openTerminal={id => opened.set(`Terminal ${id}`)}
        openResult={(path, line) => opened.set(`Opened ${path}:${line}`)} />
    </If>
  </View>;
});
