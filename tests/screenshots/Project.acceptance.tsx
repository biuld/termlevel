import { open, test } from "nsh/test";

const windowOpts = {
  platform: "macos" as const,
  width: 1440,
  height: 900,
  colorScheme: "dark" as const,
};

type App = Awaited<ReturnType<typeof open>>;

function readIds(app: App) {
  return app.texts().find((t) => t.startsWith("ids:"))?.slice(4).split(",").filter(Boolean) ?? [];
}

function readMapping(app: App) {
  const raw = app.texts().find((t) => t.startsWith("g:")) ?? "";
  const [groupPart = "", tabPart = "", agentsPart = ""] = raw.split(";");
  return {
    groupId: groupPart.slice(2),
    mainTab: tabPart.slice(2),
    agents: agentsPart.slice(2).split(",").filter(Boolean),
  };
}

async function seedAgents(app: App, agents: string[], withProgress = false) {
  const specs: Array<[string, string, string, boolean]> = [
    [agents[0], "Claude", "claude-code", false],
    [agents[1], "Codex", "codex", withProgress],
    [agents[2], "Pi", "pi", false],
    [agents[3], "Antigravity", "antigravity", false],
  ];
  for (const [id, name, appKey, active] of specs) {
    await app.press(`id:tab-${id}`);
    await app.waitFor(`id:terminal-${id}`);
    const status = active
      ? `\\033]9;4;1;68\\007\\033]7501;state=working:app=${appKey}\\007`
      : `\\033]7501;state=idle:app=${appKey}\\007`;
    await app.type(`id:terminal-${id}`, `printf '\\033]0;${name}\\007${status}'; clear`);
    await app.keyboard.press("enter");
    await app.wait(250);
  }
}

test("capture hero workspace tiling with split panes and agent icons", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, true);

    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);
    await app.type(`id:terminal-${mainTab}`, "printf '\\033]0;Vim · src/lib.rs\\007'; clear; vim -n -u NONE -c 'syntax on' -c 'set number' -c 'set background=dark' src/lib.rs");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some((t) => t.includes("native_module")));
    await app.wait(350);

    const known = new Set([mainTab, ...agents]);
    await app.press("id:split-right");
    await app.waitUntil(() => readIds(app).some((id) => !known.has(id)));
    const second = readIds(app).find((id) => !known.has(id))!;
    known.add(second);
    await app.waitFor(`id:terminal-${second}`);
    await app.type(`id:terminal-${second}`, "printf '\\033]0;Git Log\\007'; clear; git log --graph --oneline --decorate --color=always -n 10");
    await app.keyboard.press("enter");
    await app.wait(500);

    await app.press("id:split-down");
    await app.waitUntil(() => readIds(app).some((id) => !known.has(id)));
    const third = readIds(app).find((id) => !known.has(id))!;
    await app.waitFor(`id:terminal-${third}`);
    await app.type(`id:terminal-${third}`, "printf '\\033]0;Matrix\\007'; clear; /opt/homebrew/bin/cmatrix -C cyan");
    await app.keyboard.press("enter");
    await app.wait(900);
    await app.hover("id:sidebar-heading");
    await app.wait(200);

    await app.screenshot("docs/assets/screenshots/01-workspace-tiling.png");
  } finally {
    app.dispose();
  }
});

test("capture unified Editor: Files and Outline/GitLens", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);

    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-panel");
    await app.waitFor("id:file-README-md");
    await app.press("id:file-README-md");
    await app.waitFor("id:files-editor");
    await app.press("id:file-src");
    await app.waitFor("id:file-src-mermaid-rs");
    await app.press("id:file-src-mermaid-rs");
    await app.waitFor("id:editor-status-blame", { timeout: 10000 });
    await app.wait(400);
    await app.hover("id:sidebar-heading");
    await app.wait(150);
    await app.screenshot("docs/assets/screenshots/02-editor-files.png");

    await app.press("id:editor-mode-outline");
    await app.waitFor("id:outline-sidebar");
    await app.waitFor("id:outline-symbol-row-0");
    await app.wait(300);
    await app.press("id:editor-status-blame");
    await app.waitFor("id:gitlens-commit-popover");
    await app.wait(500);
    await app.hover("id:sidebar-heading");
    await app.wait(200);
    await app.screenshot("docs/assets/screenshots/14-editor-outline-gitlens.png");
  } finally {
    app.dispose();
  }
});

test("capture side-by-side Markdown preview with Table of Contents", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);

    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-panel");
    await app.waitFor("id:file-README-md");
    await app.press("id:file-README-md");
    await app.waitFor("id:files-editor");
    await app.wait(250);
    await app.press("id:files-toggle-tree");
    await app.wait(200);
    await app.press("id:files-split-preview");
    await app.waitFor("id:file-text-preview");
    await app.wait(500);
    await app.press("id:preview-toc-toggle");
    await app.waitFor("id:preview-toc-panel");
    await app.wait(300);
    await app.hover("id:sidebar-heading");
    await app.wait(150);
    await app.screenshot("docs/assets/screenshots/03-markdown-preview.png");
  } finally {
    app.dispose();
  }
});

test("capture Git Changes", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);

    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-panel");
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:changes-sidebar");
    await app.waitFor("id:change-file-README-md");
    await app.press("id:change-file-README-md");
    await app.wait(700);
    await app.hover("id:sidebar-heading");
    await app.wait(150);
    await app.screenshot("docs/assets/screenshots/04-git-changes.png");
  } finally {
    app.dispose();
  }
});

test("capture Git History", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);

    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-panel");
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-commits");
    await app.wait(1000);
    await app.hover("id:sidebar-heading");
    await app.wait(150);
    await app.screenshot("docs/assets/screenshots/05-git-history.png");
  } finally {
    app.dispose();
  }
});

test("capture Search Everywhere dual-pane preview, terminal find, group editor and collapsed sidebar", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { groupId, mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);
    await app.type(`id:terminal-${mainTab}`, "printf '\\033]0;Shell\\007'; clear; git log --oneline -n 22");
    await app.keyboard.press("enter");
    await app.wait(500);

    await app.press("id:search-files");
    await app.waitFor("id:search-files-query");
    await app.type("id:search-files-query", "SearchWorkspace");
    await app.waitFor("id:search-preview-pane");
    await app.hover("id:sidebar-heading");
    await app.wait(800);
    await app.screenshot("docs/assets/screenshots/06-search-everywhere.png");
    await app.press("id:search-close");
    await app.wait(250);

    await app.press("id:pane-find");
    await app.waitFor("id:find-in-terminal");
    await app.type("id:find-query", "macOS");
    await app.hover("id:sidebar-heading");
    await app.wait(400);
    await app.screenshot("docs/assets/screenshots/07-terminal-find.png");
    await app.press("id:find-close");
    await app.wait(200);

    await app.rightClick(`id:group-${groupId}`);
    await app.waitFor("id:group-editor");
    await app.hover("id:sidebar-heading");
    await app.wait(250);
    await app.screenshot("docs/assets/screenshots/08-group-editor.png");
    await app.keyboard.press("escape");
    await app.wait(200);

    await app.press("id:toggle-sidebar");
    await app.hover("id:window-toolbar");
    await app.wait(350);
    await app.screenshot("docs/assets/screenshots/09-sidebar-collapsed.png");
  } finally {
    app.dispose();
  }
});

test("capture Settings (Appearance, Hosts) and Fleet Light theme", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", windowOpts);
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { mainTab, agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${mainTab}`);
    await app.waitFor(`id:terminal-${mainTab}`);
    await app.type(`id:terminal-${mainTab}`, "printf '\\033]0;Git Log\\007'; clear; git log --graph --oneline --decorate --color=always -n 16");
    await app.keyboard.press("enter");
    await app.wait(450);

    await app.press("id:settings");
    await app.waitFor("id:appearance-dark");
    await app.hover("id:sidebar-heading");
    await app.wait(300);
    await app.screenshot("docs/assets/screenshots/10-settings-dark.png");

    await app.press("id:settings-hosts");
    await app.hover("id:sidebar-heading");
    await app.wait(350);
    await app.screenshot("docs/assets/screenshots/11-settings-hosts.png");

    await app.press("id:settings-appearance");
    await app.waitFor("id:appearance-light");
    await app.press("id:appearance-light");
    await app.wait(350);
    await app.press("label:Close settings");
    await app.wait(450);
    await app.hover("id:sidebar-heading");
    await app.wait(150);
    await app.screenshot("docs/assets/screenshots/12-workspace-light.png");
  } finally {
    app.dispose();
  }
});

test("capture in-app notification history", async () => {
  const app = await open("./tests/screenshots/ProjectApp.tsx", {
    platform: "macos", width: 1160, height: 780, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:session-panel");
    await app.waitFor("id:screenshot-ids");
    await app.waitFor("text:❯");
    const { agents } = readMapping(app);

    await seedAgents(app, agents, false);
    await app.press(`id:tab-${agents[0]}`);
    await app.wait(250);

    const program = "\\033]7501;id=approval:state=blocked:kind=permission:app=agent:msg=TWF5IEkgYXBwbHkgdGhlc2UgY2hhbmdlcyB0byBzcmMvbGliLnJzPw==\\007\\033]7501;id=build:state=error:app=cargo:msg=QnVpbGQgZmFpbGVkOiB1bnJlc29sdmVkIGltcG9ydCBpbiBzcmMvbGliLnJzLg==\\007";
    await app.type(`id:terminal-${agents[0]}`, `printf '\\033]777;notify;Build finished;All workspace tests passed. The build is ready.\\007${program}'; clear`);
    await app.keyboard.press("enter");
    await app.waitFor("id:notifications-unread");
    await app.press("id:notifications");
    await app.waitFor("id:notifications-history");
    await app.hover("id:sidebar-heading");
    await app.wait(400);
    await app.screenshot("docs/assets/screenshots/13-notifications.png");
  } finally {
    app.dispose();
  }
});
