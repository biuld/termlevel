import { cleanup, keymap, mount, signal, Text, View } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import type { SearchTransport } from "../../../ui/search/types";
import { createWorkspace } from "../../../ui/workspace/state";
import { PreviewTerminal } from "./preview/Terminal";
import { filesFixture, searchFixture } from "./search";

mount(() => {
  const workspace = createWorkspace();
  const stats = signal({ pathStarts: 0, pathCancels: 0, textStarts: 0, textCancels: 0 });
  let tick = 0;

  workspace.patchTab("prototype", {
    status: { state: "working", label: "Working", app: "claude-code", detail: "Thinking", pendingCount: 0 },
    statusRevision: 1,
  });
  workspace.patchTab("preview", {
    status: {
      state: "working", label: "Working", app: "codex", detail: "Building",
      progress: { source: "status", state: "set", percent: 40, indeterminate: false, animate: false, label: "40%" },
      pendingCount: 0,
    },
    statusRevision: 1,
  });

  const instrumentedSearch: SearchTransport = {
    query: (root, query, options) => searchFixture.query(root, query, options),
    queryPaths: (root, query, options) => searchFixture.queryPaths!(root, query, options),
    queryPathsStream: (root, query, options, handlers) => {
      stats.update((s) => ({ ...s, pathStarts: s.pathStarts + 1 }));
      const inner = searchFixture.queryPathsStream!(root, query, options, handlers);
      return {
        cancel: () => {
          stats.update((s) => ({ ...s, pathCancels: s.pathCancels + 1 }));
          inner.cancel();
        },
      };
    },
    queryStream: (root, query, options, handlers) => {
      stats.update((s) => ({ ...s, textStarts: s.textStarts + 1 }));
      let cancelled = false;
      void searchFixture.query(root, query, options).then((res) => {
        if (!cancelled) handlers.onChunk({ ...res, done: true });
      });
      return {
        cancel: () => {
          cancelled = true;
          stats.update((s) => ({ ...s, textCancels: s.textCancels + 1 }));
        },
      };
    },
  };

  const unbind = [
    keymap.bind("mod+shift+1", () => {
      tick += 1;
      workspace.patchTab("prototype", {
        status: {
          state: "working", label: "Working", app: "claude-code",
          detail: `Step ${tick}`,
          progress: { source: "status", state: "set", percent: (tick * 10) % 100, indeterminate: false, animate: false, label: `${(tick * 10) % 100}%` },
          pendingCount: 0,
        },
        statusRevision: tick + 1,
      });
      workspace.patchTab("preview", {
        title: `Build & preview (${tick})`,
        status: {
          state: "working", label: "Working", app: "codex",
          detail: `Task ${tick}`,
          progress: { source: "status", state: "set", percent: (tick * 15) % 100, indeterminate: false, animate: false, label: `${(tick * 15) % 100}%` },
          pendingCount: 0,
        },
        statusRevision: tick + 1,
      });
      workspace.patchTab("colors", {
        title: `Color test (${tick})`,
        status: { state: "working", label: "Working", app: "opencode", detail: `Run ${tick}`, pendingCount: 0 },
        statusRevision: tick + 1,
      });
    }, { when: "always" }),
    keymap.bind("mod+shift+2", () => {
      workspace.patchTab("preview", {
        status: { state: "blocked", label: "Needs approval", app: "codex", detail: "Apply patch?", pendingCount: 1 },
        statusRevision: 100,
      });
    }, { when: "always" }),
    keymap.bind("mod+shift+3", () => {
      workspace.patchTab("preview", {
        status: { state: "done", label: "Done", app: "codex", detail: "Finished", pendingCount: 0 },
        statusRevision: 101,
      });
    }, { when: "always" }),
  ];
  cleanup(() => unbind.forEach((fn) => fn()));

  return <View class="flex-1">
    <WorkspaceApp workspace={workspace} files={filesFixture} search={instrumentedSearch} previewSurface={PreviewTerminal} />
    <Text testID="search-lane-counts">
      {`path:${stats().pathStarts}/${stats().pathCancels} text:${stats().textStarts}/${stats().textCancels}`}
    </Text>
  </View>;
});
