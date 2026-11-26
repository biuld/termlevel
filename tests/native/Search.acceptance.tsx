import { expect, open, test } from "nsh/test";

test("output search reveals the selected duplicate in a background PTY during resize and writes", async () => {
  const app = await open("./tests/terminal/fixtures/WorkspaceFixture.tsx", {
    platform: "macos", width: 1024, height: 650, colorScheme: "dark",
  });
  const padding = "0123456789".repeat(6);
  const old = `older-${padding} API_TIMEOUT`;
  const recent = "recent API_TIMEOUT";
  const output = (text: string) => app.texts().some(value => value.includes(text));
  try {
    await app.type("id:session-panel",
      `printf 'older-%s API_%s\\n' ${padding} TIMEOUT; ` +
      "i=0; while [ $i -lt 60 ]; do printf 'first filler line %s\\n' $i; i=$((i+1)); done; " +
      "printf 'recent API_%s\\n' TIMEOUT; " +
      "i=0; while [ $i -lt 25 ]; do printf 'concurrent filler %s\\n' $i; i=$((i+1)); sleep 0.5; done");
    await app.keyboard.press("enter");
    await app.waitUntil(() => output(recent) && output("concurrent filler 0"));
    await app.press("id:titlebar-new-terminal");
    await app.waitFor("label:Terminal 2");
    await app.press("id:search-files");
    await app.type("id:search-files-query", "API_TIMEOUT");
    await app.waitFor(`label:${old}, Terminal 1, Ungrouped`);
    await app.press("id:search-scope-output");
    await app.waitFor(`label:${recent}, Terminal 1, Ungrouped`);
    await app.waitFor(`label:${old}, Terminal 1, Ungrouped`);
    await app.hover("id:search-files-query");
    await app.screenshot("artifacts/native-search-output-results.png");

    await app.setViewport(660, 540);
    await app.keyboard.press("down");
    await app.keyboard.press("enter");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await app.waitUntil(() => output(`older-${padding.slice(0, 20)}`));
    expect(output(recent)).toBe(false);
    await app.screenshot("artifacts/native-search-output-reveal.png");
  } finally {
    app.dispose();
  }
});

test("opening overwritten terminal output leaves the query open", async () => {
  const app = await open("./tests/terminal/fixtures/WorkspaceFixture.tsx", {
    platform: "macos", width: 900, height: 600,
  });
  try {
    await app.type("id:session-panel",
      "printf 'gone_%s\\n' OUTPUT; sleep 3; printf '\\033[1A\\r\\033[2K%s line\\n' replacement");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some(value => value.includes("gone_OUTPUT")));
    await app.press("id:search-files");
    await app.press("id:search-scope-output");
    await app.type("id:search-files-query", "gone_OUTPUT");
    await app.waitFor("label:gone_OUTPUT, Terminal 1, Ungrouped");
    await app.waitUntil(() => app.texts().some(value => value.includes("replacement line")));
    await app.keyboard.press("enter");
    await app.waitFor("text:This output changed or scrolled out of the buffer.");
    expect(app.shows("id:search-panel")).toBe(true);
  } finally {
    app.dispose();
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`mixed search shows source-specific results in the ${colorScheme} appearance`, async () => {
    const app = await open("./tests/workspace/fixtures/MixedSearch.tsx", {
      platform: "macos", width: 820, height: 520, colorScheme,
    });
    try {
      await app.waitFor("id:search-terminal-repro");
      await app.screenshot(`artifacts/native-search-centered-recent-${colorScheme}.png`);
      await app.type("id:search-files-query", "timeout");
      await app.waitFor("id:search-result-0");
      await app.keyboard.press("mod+shift+y");
      await app.waitFor("id:search-output-output-42");
      await app.waitFor("id:search-terminal-repro");
      await app.screenshot(`artifacts/native-search-mixed-${colorScheme}.png`);
      await app.setViewport(640, 420);
      await app.waitFor("id:search-result-0");
      await app.screenshot(`artifacts/native-search-centered-narrow-${colorScheme}.png`);
      await app.press("id:search-close");
      await app.waitUntil(() => !app.shows("id:search-panel"));
    } finally {
      app.dispose();
    }
  });
}

test("compact terminal find shows status and navigates at narrow window widths", async () => {
  const app = await open("./tests/terminal/fixtures/WorkspaceFixture.tsx", {
    platform: "macos", width: 1000, height: 620, colorScheme: "dark",
  });
  const hasOutput = (text: string) => app.texts().some(value => value.includes(text));
  try {
    await app.type("id:session-panel",
      "before=$(stty size); printf 'LOCAL_%s first\\nLOCAL_%s second\\n' FIND FIND; " +
      "sleep 3; if [ \"$before\" = \"$(stty size)\" ]; then printf 'GRID_%s\\n' STABLE; fi");
    await app.keyboard.press("enter");
    await app.waitUntil(() => hasOutput("LOCAL_FIND second"));
    await app.keyboard.press("mod+f");
    await app.type("id:find-query", "not-in-the-buffer");
    await app.waitFor("text:No matches");
    await app.clear("id:find-query");
    await app.type("id:find-query", "LOCAL_FIND");
    await app.waitFor("text:1 of 2");
    await app.waitUntil(() => hasOutput("GRID_STABLE"));
    await app.waitFor("text:1 of 2");
    await app.screenshot("artifacts/native-terminal-find.png");

    await app.keyboard.press("enter");
    await app.waitFor("text:2 of 2");
    await app.press("id:find-previous");
    await app.waitFor("text:1 of 2");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:find-in-terminal"));

    await app.setViewport(640, 480);
    await app.press("id:pane-find");
    await app.waitFor("text:1 of 2");
    await app.hover("id:find-query");
    await app.screenshot("artifacts/native-terminal-find-narrow.png");
    await app.press("id:pane-find");
    await app.waitUntil(() => !app.shows("id:find-in-terminal"));
  } finally {
    app.dispose();
  }
});
