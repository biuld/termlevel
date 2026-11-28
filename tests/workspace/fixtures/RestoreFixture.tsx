import { PreviewTerminal } from "./preview/Terminal";
import { previewGit } from "./preview/git";
import { mount, signal, View } from "nsh";
import { createWorkspace } from "../../../ui/workspace/state";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { createSettingsStore, loadPersistedState, type PersistedAppState } from "../../../ui/state";

// The fake transport gives restored tabs deterministic new session ids without
// starting processes. Storage is the headless test's own seeded key-value store.
let sequence = 0;
const transport = {
  cwd: "/Users/test",
  list: () => [],
  open: (cwd: string, hostId?: string) => {
    const rawId = `session-${++sequence}`;
    const id = hostId && hostId !== "local" ? `${hostId}::${rawId}` : rawId;
    // One sentinel lets a test exercise the missing-directory fallback.
    return cwd === "/missing"
      ? { id, cwd, title: "", state: "error", exitCode: null, error: "Cannot open directory" }
      : { id, cwd, title: `Shell ${sequence}`, state: "running", exitCode: null, error: null };
  },
  close: () => {},
};

function RestoredWorkspace(props: { state: PersistedAppState }) {
  const settings = createSettingsStore(props.state.settings);
  const workspace = createWorkspace(transport, { snapshot: props.state.workspace, settings });
  return <WorkspaceApp workspace={workspace} snapshot={props.state.workspace} settingsSnapshot={props.state.settings}
    git={previewGit} previewSurface={PreviewTerminal} persist />;
}

mount(() => {
  const loaded = signal<PersistedAppState | null>(null);
  void loadPersistedState().then((state) => { if (!loaded()) loaded.set(state); });
  return <View class="flex-1">
    <If when={loaded()}>{(value) => <RestoredWorkspace state={value()} />}</If>
  </View>;
});
