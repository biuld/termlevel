import { computed, signal } from "nsh";
import type { LinkEditor, LinkRule, WorkspaceSnapshot } from "../workspace-snapshot";

/** Link detection and editor preferences, persisted with the workspace. */
export function createLinkSettings(snapshot: WorkspaceSnapshot | null) {
  const openLinkEditor = signal<LinkEditor>(snapshot?.openLinkEditor ?? "system");
  const openLinkCommand = signal(snapshot?.openLinkCommand ?? "");
  const linkSchemes = signal(snapshot?.linkSchemes ?? "");
  const linkUrls = signal(snapshot?.linkUrls !== false);
  const linkPaths = signal(snapshot?.linkPaths !== false);
  const linkRules = signal<LinkRule[]>(snapshot?.linkRules ?? []);
  // The native resolver receives one compact prop; computed keeps it stable
  // until a link setting actually changes.
  const linkSettingsJson = computed(() => JSON.stringify({
    schemes: linkSchemes(),
    urls: linkUrls(),
    paths: linkPaths(),
    rules: linkRules(),
  }));
  return {
    openLinkEditor,
    openLinkCommand,
    linkSchemes,
    linkUrls,
    linkPaths,
    linkRules,
    linkSettingsJson,
    snapshotFields: () => ({
      openLinkEditor: openLinkEditor(),
      openLinkCommand: openLinkCommand() || null,
      linkSchemes: linkSchemes() || null,
      linkUrls: linkUrls(),
      linkPaths: linkPaths(),
      linkRules: linkRules(),
    }),
  };
}
