import { cleanup, mount, token } from "nsh";
import { Notifications, Runtime, Sessions } from "termlevel/native";
import { createWorkspace } from "../../../ui/workspace/state";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";

// Exercise the production workspace with a deterministic real shell. User
// shell profiles/history are covered by separate native acceptance runs.
mount(() => {
  Sessions.shutdown();
  cleanup(() => Sessions.shutdown());
  Notifications.clear();
  const workspace = createWorkspace({
    cwd: Runtime.cwd(), list: Sessions.list,
    open: (cwd) => Sessions.open({ cwd, foreground: token("terminal-foreground"), background: token("terminal-background"), shell: "/bin/sh" }),
    close: Sessions.close,
  });
  // The production app starts empty; this fixture starts with one shell.
  if (!workspace.tabs().length) workspace.addTab();
  return <WorkspaceApp shell="/bin/sh" workspace={workspace} />;
});
