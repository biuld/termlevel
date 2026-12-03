import { setColorScheme, signal, View } from "nsh";
import { Runtime } from "termlevel/native";
import { isMacWindowBackdrop } from "./window-backdrop";
import { WorkspaceApp } from "./WorkspaceApp";
import { applyFonts, interfaceFont, interfaceFonts, monoFont, monoFonts } from "../shared/fonts";
import { loadPersistedState, type PersistedAppState } from "../state";

/**
 * Loads persisted settings and workspace structure before mounting the app,
 * so restored fonts and appearance apply on the first frame. A first launch
 * has no document: the workspace starts empty instead of opening a shell.
 */
export function WorkspaceRoot() {
  // Preview stays synchronous and deterministic: it never reads real storage.
  if (Runtime.previewMode()) return <WorkspaceApp />;

  const loaded = signal<PersistedAppState | null>(null);
  void loadPersistedState().then((state) => {
    if (loaded()) return;
    if (state.settings) {
      if (state.settings.interfaceFont && interfaceFonts.some((font) => font.id === state.settings!.interfaceFont)) {
        interfaceFont.set(state.settings.interfaceFont);
      }
      if (state.settings.monoFont && monoFonts.some((font) => font.id === state.settings!.monoFont)) {
        monoFont.set(state.settings.monoFont);
      }
      setColorScheme(state.settings.appearance);
      applyFonts();
    }
    loaded.set(state);
  });

  // WorkspaceApp owns the window floor; this host stays clear so the frosted material can show through.
  return <View class={isMacWindowBackdrop ? "flex-1 bg-transparent" : "flex-1 bg-chrome"}>
    <If when={loaded()}>{(value) =>
      <WorkspaceApp snapshot={value().workspace} settingsSnapshot={value().settings} persist />
    }</If>
  </View>;
}
