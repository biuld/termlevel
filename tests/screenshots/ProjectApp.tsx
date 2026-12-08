import { cleanup, mount, signal, Text, token, View } from "nsh";
import { Notifications, Runtime, Sessions } from "termlevel/native";
import { WorkspaceApp } from "../../ui/app/WorkspaceApp";
import { setRememberedPanelSize } from "../../ui/search/panel-size";
import { createSettingsStore, parseSettingsRecord } from "../../ui/state";
import { createWorkspace } from "../../ui/workspace/state";

const SHELL = "/tmp/termlevel-screenshot-shell";

// Real-project screenshot host: opens the current Termlevel repository with a
// neutral bash shell wrapper and non-persisted settings so real workspace
// storage and shell profiles are never modified.
mount(() => {
  Notifications.clear();
  setRememberedPanelSize({ width: 1080, height: 640 });
  const cwd = Runtime.cwd();
  const settings = createSettingsStore(parseSettingsRecord({
    appearance: "dark",
    editorSoftWrap: true,
    editorGitHeatmap: true,
    hosts: [
      {
        id: "dev-mac",
        label: "Mac Studio",
        kind: "remote",
        target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        relayUrl: null,
        icon: "desktop",
      },
    ],
  }));
  const workspace = createWorkspace({
    cwd,
    list: Sessions.list,
    open: (dir, hostId, groupId) => Sessions.open({
      cwd: dir,
      foreground: token("terminal-foreground"),
      background: token("terminal-background"),
      shell: SHELL,
      hostId: hostId ?? null,
      groupId: groupId ?? null,
    }),
    close: Sessions.close,
  }, { settings });

  const projectGroup = workspace.addGroup(cwd);
  workspace.patchGroup(projectGroup, { title: "termlevel", color: "purple" });
  const mainTab = workspace.tabs().find((tab) => tab.groupId === projectGroup)!.id;

  const agentsGroup = workspace.addGroup(cwd);
  workspace.patchGroup(agentsGroup, { title: "Agents", color: "blue" });
  const agent1 = workspace.tabs().find((tab) => tab.groupId === agentsGroup)!.id;
  const agent2 = workspace.addTab(agentsGroup, true, cwd);
  const agent3 = workspace.addTab(agentsGroup, true, cwd);
  const agent4 = workspace.addTab(agentsGroup, true, cwd);

  workspace.select(mainTab);

  const ids = signal("");
  const timer = setInterval(() => {
    ids.set(Sessions.list().map((session) => session.id).join(","));
  }, 100);
  cleanup(() => clearInterval(timer));

  return <View class="flex-1">
    <WorkspaceApp shell={SHELL} workspace={workspace} />
    <Text testID="session-ids" style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, opacity: 0 }}>
      {`ids:${ids()}`}
    </Text>
    <Text testID="screenshot-ids" style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, opacity: 0 }}>
      {`g:${projectGroup};t:${mainTab};a:${agent1},${agent2},${agent3},${agent4}`}
    </Text>
  </View>;
});
