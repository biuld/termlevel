import { cleanup, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Sessions, SessionTerminal } from "termlevel/native";
import { StandaloneEditor } from "../../../ui/files/StandaloneEditor";
import { nativeFileTransport } from "../../../ui/files/native-files";
import { createWorkspace } from "../../../ui/workspace/state";

mount(() => {
  const session = Sessions.open({ cwd: "/tmp", shell: "/bin/sh" });
  cleanup(() => Sessions.close(session.id));
  const root = `/tmp/termlevel-standalone-watch-${Date.now()}-${session.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const workspace = createWorkspace();
  const shown = signal(true);
  return <View class="absolute inset-0 flex-col">
    <SessionTerminal testID="watch-terminal" sessionId={session.id}
      accessibilityLabel="File watch test shell" class="h-40 shrink-0" />
    <View class="h-8 shrink-0 flex-row gap-2">
      <Button class="h-8 px-2" testID="watch-open-first" onPress={() => workspace.openEditorFile(`${root}/first.md`)}>First</Button>
      <Button class="h-8 px-2" testID="watch-open-second" onPress={() => workspace.openEditorFile(`${root}/second.md`)}>Second</Button>
      <Button class="h-8 px-2" testID="watch-toggle-visible" onPress={() => shown.set(!shown())}>Toggle editor</Button>
    </View>
    <Text>{root}</Text>
    <If when={workspace.standaloneEditor().open}>
      <View class="min-h-0 flex-1" style={{ visibility: shown() ? "visible" : "hidden" }}>
        <StandaloneEditor workspace={workspace} visible={shown()} files={nativeFileTransport} notify={() => {}} />
      </View>
    </If>
  </View>;
});
