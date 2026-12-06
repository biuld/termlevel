import { mount, signal, Text, token, View } from "nsh";
import { NativeInputProbe, Runtime, Sessions } from "termlevel/native";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { createWorkspace } from "../../../ui/workspace/state";

mount(() => {
  const workspace = createWorkspace({
    cwd: Runtime.cwd(),
    list: Sessions.list,
    open: (cwd) => Sessions.open({ cwd, foreground: token("terminal-foreground"), background: token("terminal-background"), shell: "/bin/sh" }),
    close: Sessions.close,
  });
  const firstId = workspace.tabs()[0]?.id ?? workspace.addTab();
  const status = signal("ready");

  function run(label: string, work: () => Promise<string>) {
    void work().then((out) => status.set(`${label}:${out}`)).catch((err) => status.set(`${label}:ERR:${String(err)}`));
  }

  return <View class="flex-1">
    <WorkspaceApp workspace={workspace} />
    <View class="flex-row gap-1">
      <View testID="tray-open" onPress={() => run("open", async () => {
        await NativeInputProbe.trayMenu("capture", "");
        return NativeInputProbe.trayMenu("begin-tracking", "");
      })}><Text>open</Text></View>
      <View testID="tray-churn" onPress={() => {
        workspace.patchTab(firstId, {
          title: "⠋ Spinning Agent",
          status: { state: "working", label: "Working", detail: "tick", app: "agent", agentApp: "agent", pendingCount: 0, progress: null },
          statusRevision: 99,
        });
        workspace.addTab();
        status.set(`churn:${workspace.tabs().length}`);
      }}><Text>churn</Text></View>
      <View testID="tray-click-settings" onPress={() => run("settings", async () => {
        await NativeInputProbe.trayMenu("end-tracking", "");
        return NativeInputProbe.trayMenu("trigger-captured", "Settings…");
      })}><Text>settings</Text></View>
      <View testID="tray-list" onPress={() => run("list", () => NativeInputProbe.trayMenu("list", ""))}><Text>list</Text></View>
      <Text testID="tray-status">{status()}</Text>
    </View>
  </View>;
});
