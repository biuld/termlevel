import { mount, signal, View } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { loadPersistedState, type PersistedAppState } from "../../../ui/state";
import { previewGit } from "./preview/git";
import { PreviewTerminal } from "./preview/Terminal";

mount(() => {
  const loaded = signal<PersistedAppState | null>(null);
  void loadPersistedState().then((state) => { if (!loaded()) loaded.set(state); });
  return <View class="flex-1">
    <If when={loaded()}>{(value) =>
      <WorkspaceApp snapshot={value().workspace} settingsSnapshot={value().settings}
        git={previewGit} previewSurface={PreviewTerminal} persist />
    }</If>
  </View>;
});
