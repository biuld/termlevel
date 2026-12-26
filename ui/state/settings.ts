import { computed, effect, signal, token } from "nsh";
import { Hosts, Runtime, Sessions } from "termlevel/native";
import { interfaceFont, interfaceFonts, monoFont, resolveMonoFont } from "../shared/fonts";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { NewTabDirectory, SessionEnvVar } from "./session-config";
import {
  clampSidebarPetHeight,
  SETTINGS_VERSION,
  SIDEBAR_PET_HEIGHT_DEFAULT,
  type Appearance,
  type ChangedFilesView,
  type DiffLayout,
  type EditorAutoSave,
  type EditorHardTabs,
  type EditorTabSize,
  type LinkEditor,
  type LinkRule,
  type RemoteHostConfig,
  type SettingsSnapshot,
  type SidebarPosition,
  type TabDropAction,
  type TerminalCursorStyle,
  type TerminalIdentity,
  type WindowTranslucency,
} from "./settings-schema";

/**
 * Single owner of persistent global application settings (appearance, fonts,
 * terminal preferences, macOS system integration, and link rules).
 * Persisted independently of workspace structure under `Storage["settings"]`.
 */
export function createSettingsStore(initial?: SettingsSnapshot | null) {
  if (initial?.interfaceFont && interfaceFonts.some((font) => font.id === initial.interfaceFont)) {
    interfaceFont.set(initial.interfaceFont);
  }
  const resolvedMono = resolveMonoFont(initial?.monoFont);
  if (resolvedMono) {
    monoFont.set(resolvedMono);
  }

  const appearance = signal<Appearance>(initial?.appearance ?? "system");
  const sidebarPosition = signal<SidebarPosition>(initial?.sidebarPosition ?? "right");
  const windowTranslucency = signal<WindowTranslucency>(initial?.windowTranslucency ?? "medium");
  const workingIndicator = signal<WorkingIndicatorKind>(initial?.workingIndicator ?? "bars");
  const sidebarPet = signal(initial?.sidebarPet !== false);
  const sidebarPetId = signal<string | null>(initial?.sidebarPetId ?? null);
  const sidebarPetHeight = signal(
    initial?.sidebarPetHeight != null
      ? clampSidebarPetHeight(initial.sidebarPetHeight)
      : SIDEBAR_PET_HEIGHT_DEFAULT,
  );
  const terminalIdentity = signal<TerminalIdentity>(initial?.terminalIdentity ?? "termlevel");
  const shellIntegration = signal(initial?.shellIntegration !== false);
  const defaultShell = signal(initial?.defaultShell ?? "");
  const defaultShellArgs = signal(initial?.defaultShellArgs ?? "");
  const loginShell = signal(initial?.loginShell !== false);
  const newTabDirectory = signal<NewTabDirectory>(initial?.newTabDirectory ?? "inherit");
  const defaultWorkingDirectory = signal(initial?.defaultWorkingDirectory ?? "");
  const sessionEnv = signal<SessionEnvVar[]>(initial?.sessionEnv ? initial.sessionEnv.map((e) => ({ ...e })) : []);
  const cursorStyle = signal<TerminalCursorStyle>(initial?.cursorStyle ?? "block");
  const doubleShiftSearch = signal(initial?.doubleShiftSearch !== false);
  const tabDropAction = signal<TabDropAction>(initial?.tabDropAction ?? "group");

  const savedFont = initial?.fontSize;
  const fontSize = signal(savedFont != null ? Math.min(24, Math.max(10, savedFont)) : token("text-terminal"));
  const scrollStep = Runtime.scrollbackStep();
  const savedScrollback = initial?.scrollback;
  const scrollback = signal(savedScrollback != null && scrollStep > 0
    ? Math.min(Runtime.scrollbackMax(), Math.max(Runtime.scrollbackMin(), Math.round(savedScrollback / scrollStep) * scrollStep))
    : Runtime.scrollbackLimit());
  effect(() => { Sessions.setScrollback(scrollback()); });

  const systemNotifications = signal(initial?.systemNotifications ?? false);
  const showInMenuBar = signal(initial?.showInMenuBar ?? true);
  const showSessionCountInMenuBar = signal(initial?.showSessionCountInMenuBar ?? true);
  const keepSessionsOnQuit = signal(initial?.keepSessionsOnQuit ?? true);
  const hideFromScreenCapture = signal(initial?.hideFromScreenCapture === true);
  const showHiddenFiles = signal(initial?.showHiddenFiles === true);
  const autoFocusActiveFile = signal(initial?.autoFocusActiveFile !== false);
  const diffLayout = signal<DiffLayout>(initial?.diffLayout === "split" ? "split" : "unified");
  const diffIgnoreWhitespace = signal(initial?.diffIgnoreWhitespace === true);
  const changedFilesView = signal<ChangedFilesView>(initial?.changedFilesView === "list" ? "list" : "tree");
  const editorSoftWrap = signal(initial?.editorSoftWrap === true);
  const editorTabSize = signal<EditorTabSize>(
    initial?.editorTabSize === 2 || initial?.editorTabSize === 4 || initial?.editorTabSize === 8
      ? initial.editorTabSize
      : null,
  );
  const editorHardTabs = signal<EditorHardTabs>(
    typeof initial?.editorHardTabs === "boolean" ? initial.editorHardTabs : null,
  );
  const savedEditorFont = initial?.editorFontSize;
  const editorFontSize = signal<number | null>(
    savedEditorFont != null ? Math.min(24, Math.max(10, Math.round(savedEditorFont))) : null,
  );
  const editorRulers = signal<number[]>(initial?.editorRulers ? [...initial.editorRulers] : []);
  const editorIndentGuides = signal(initial?.editorIndentGuides !== false);
  const editorAutoClose = signal(initial?.editorAutoClose !== false);
  const editorShowWhitespaces = signal(initial?.editorShowWhitespaces === true);
  const editorAutoSave = signal<EditorAutoSave>(
    initial?.editorAutoSave === "afterDelay" || initial?.editorAutoSave === "onFocusChange"
      ? initial.editorAutoSave
      : "off",
  );
  const editorTrimTrailingWhitespace = signal(initial?.editorTrimTrailingWhitespace === true);
  const editorGitBlameStatusBar = signal(initial?.editorGitBlameStatusBar !== false);
  const editorGitHeatmap = signal(initial?.editorGitHeatmap === true);
  const editorGitCodeLens = signal(initial?.editorGitCodeLens !== false);
  const editorGitInlineBlame = signal(initial?.editorGitInlineBlame !== false);

  const openLinkEditor = signal<LinkEditor>(initial?.openLinkEditor ?? "system");
  const openLinkCommand = signal(initial?.openLinkCommand ?? "");
  const linkSchemes = signal(initial?.linkSchemes ?? "");
  const linkUrls = signal(initial?.linkUrls !== false);
  const linkPaths = signal(initial?.linkPaths !== false);
  const linkRules = signal<LinkRule[]>(initial?.linkRules ?? []);
  const hosts = signal<RemoteHostConfig[]>(initial?.hosts ?? []);

  // Keep the native HostRegistry synchronized with persisted SSH hosts.
  // Preview mode never registers or dials real remote daemons.
  const syncedHostIds = new Set<string>();
  effect(() => {
    const configured = hosts();
    if (Runtime.previewMode()) return;
    const nextIds = new Set<string>();
    for (const host of configured) {
      nextIds.add(host.id);
      try {
        Hosts.upsert({
          id: host.id,
          label: host.label,
          kind: host.kind,
          target: host.target,
          relayUrl: host.relayUrl ?? null,
          directAddrs: null,
          pairToken: null,
        });
      } catch {
        // Invalid host entries are surfaced in Settings -> Hosts.
      }
    }
    for (const prev of syncedHostIds) {
      if (!nextIds.has(prev)) {
        try { Hosts.remove(prev); } catch { /* ignore */ }
      }
    }
    syncedHostIds.clear();
    for (const id of nextIds) syncedHostIds.add(id);
  });

  // The native link resolver receives one compact JSON prop; computed keeps it
  // stable until a link detection setting actually changes.
  const linkSettingsJson = computed(() => JSON.stringify({
    schemes: linkSchemes(),
    urls: linkUrls(),
    paths: linkPaths(),
    rules: linkRules(),
  }));

  function snapshot(): SettingsSnapshot {
    return {
      version: SETTINGS_VERSION,
      appearance: appearance(),
      sidebarPosition: sidebarPosition(),
      windowTranslucency: windowTranslucency(),
      interfaceFont: interfaceFont(),
      monoFont: monoFont(),
      fontSize: fontSize(),
      scrollback: scrollback(),
      terminalIdentity: terminalIdentity(),
      shellIntegration: shellIntegration(),
      defaultShell: defaultShell().trim() || null,
      defaultShellArgs: defaultShellArgs().trim() || null,
      loginShell: loginShell(),
      newTabDirectory: newTabDirectory(),
      defaultWorkingDirectory: defaultWorkingDirectory().trim() || null,
      sessionEnv: sessionEnv(),
      cursorStyle: cursorStyle(),
      doubleShiftSearch: doubleShiftSearch(),
      workingIndicator: workingIndicator(),
      sidebarPet: sidebarPet(),
      sidebarPetId: sidebarPetId(),
      sidebarPetHeight: sidebarPetHeight(),
      tabDropAction: tabDropAction(),
      systemNotifications: systemNotifications(),
      showInMenuBar: showInMenuBar(),
      showSessionCountInMenuBar: showSessionCountInMenuBar(),
      keepSessionsOnQuit: keepSessionsOnQuit(),
      hideFromScreenCapture: hideFromScreenCapture(),
      showHiddenFiles: showHiddenFiles(),
      autoFocusActiveFile: autoFocusActiveFile(),
      diffLayout: diffLayout(),
      diffIgnoreWhitespace: diffIgnoreWhitespace(),
      changedFilesView: changedFilesView(),
      editorSoftWrap: editorSoftWrap(),
      editorTabSize: editorTabSize(),
      editorHardTabs: editorHardTabs(),
      editorFontSize: editorFontSize(),
      editorRulers: editorRulers(),
      editorIndentGuides: editorIndentGuides(),
      editorAutoClose: editorAutoClose(),
      editorShowWhitespaces: editorShowWhitespaces(),
      editorAutoSave: editorAutoSave(),
      editorTrimTrailingWhitespace: editorTrimTrailingWhitespace(),
      editorGitBlameStatusBar: editorGitBlameStatusBar(),
      editorGitHeatmap: editorGitHeatmap(),
      editorGitCodeLens: editorGitCodeLens(),
      editorGitInlineBlame: editorGitInlineBlame(),
      openLinkEditor: openLinkEditor(),
      openLinkCommand: openLinkCommand() || null,
      linkSchemes: linkSchemes() || null,
      linkUrls: linkUrls(),
      linkPaths: linkPaths(),
      linkRules: linkRules(),
      hosts: hosts(),
    };
  }

  return {
    appearance,
    sidebarPosition,
    windowTranslucency,
    interfaceFont,
    monoFont,
    workingIndicator,
    sidebarPet,
    sidebarPetId,
    sidebarPetHeight,
    fontSize,
    scrollback,
    terminalIdentity,
    shellIntegration,
    defaultShell,
    defaultShellArgs,
    loginShell,
    newTabDirectory,
    defaultWorkingDirectory,
    sessionEnv,
    cursorStyle,
    doubleShiftSearch,
    tabDropAction,
    systemNotifications,
    showInMenuBar,
    showSessionCountInMenuBar,
    keepSessionsOnQuit,
    hideFromScreenCapture,
    showHiddenFiles,
    autoFocusActiveFile,
    diffLayout,
    diffIgnoreWhitespace,
    changedFilesView,
    editorSoftWrap,
    editorTabSize,
    editorHardTabs,
    editorFontSize,
    editorRulers,
    editorIndentGuides,
    editorAutoClose,
    editorShowWhitespaces,
    editorAutoSave,
    editorTrimTrailingWhitespace,
    editorGitBlameStatusBar,
    editorGitHeatmap,
    editorGitCodeLens,
    editorGitInlineBlame,
    openLinkEditor,
    openLinkCommand,
    linkSchemes,
    linkUrls,
    linkPaths,
    linkRules,
    hosts,
    linkSettingsJson,
    snapshot,
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
