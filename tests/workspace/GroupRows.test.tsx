import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1200, height: 780, colorScheme: "dark" as const, modules: { "termlevel/native": { "Runtime.previewMode": true } } };

test("hovering and pressing the group badge leave the row background and selected terminal intact", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  const row = "id:group-workspace-termlevel";
  const hover = "id:group-hover-termlevel";
  await app.hover(row);
  expect(app.viewStyle(row)?.backgroundColor ?? null).toBe(null);
  expect(app.viewStyle(hover)?.opacity).toBe(0);
  expect(app.shows("id:group-host-badge-termlevel")).toBe(false);
  await app.hover("id:group-termlevel");
  expect(app.viewStyle(hover)?.opacity).toBe(1);
  await app.press("id:group-termlevel");
  expect(app.shows("id:terminal-prototype")).toBe(true);
  expect(app.shows("id:tab-prototype")).toBe(false);
  await app.press("id:group-termlevel");
  expect(app.shows("id:tab-prototype")).toBe(true);
  app.dispose();
});

test("a folded group in the compact rail keeps its active tab and counts hidden tabs", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await app.type("id:terminal-prototype", "echo folded-output");
  await app.keyboard.press("enter");
  await app.press("id:group-termlevel");
  await app.press("id:toggle-sidebar");
  expect(app.shows("id:group-termlevel >> text:t")).toBe(true);
  expect(app.shows("id:tab-prototype")).toBe(true);
  expect(app.shows("id:tab-preview")).toBe(false);
  expect(app.texts()).toContain("+1");
  await app.waitFor("text:folded-output");
  await app.press("id:tab-home");
  expect(app.shows("id:tab-prototype")).toBe(false);
  expect(app.texts()).toContain("+2");
  await app.press("id:group-hidden-termlevel");
  expect(app.shows("id:tab-prototype")).toBe(true);
  expect(app.shows("id:tab-preview")).toBe(true);
  expect(app.shows("id:group-hidden-termlevel")).toBe(false);
  await app.press("id:tab-prototype");
  await app.waitFor("text:folded-output");
  expect(app.count("id:terminal-prototype")).toBe(1);
});

test("an empty group badge opens the group and can create its first terminal", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  try {
    await app.press("id:tab-colors");
    await app.keyboard.press("mod+w");
    await app.press("id:tab-prototype");
    expect(app.shows("id:empty-state")).toBe(false);
    await app.press("id:group-playground");
    await app.waitFor("id:empty-state >> text:Open a terminal in this group.");
    expect(app.shows("id:group-workspace-playground")).toBe(true);

    await app.press("id:tab-prototype");
    await app.press("id:toggle-sidebar");
    await app.press("id:group-playground");
    await app.waitFor("id:empty-state");
    expect(app.shows("id:group-workspace-playground")).toBe(true);
    await app.press("id:empty-new-terminal");
    await app.waitFor("id:terminal-tab-1");
    expect(app.shows("id:group-workspace-playground")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("the group editor changes color and name while keeping terminal output", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await app.type("id:terminal-prototype", "echo group-editor-retains-output");
  await app.keyboard.press("enter");
  const before = app.spanStyle("id:group-termlevel >> text:termlevel").color;
  await app.rightClick("id:group-termlevel");
  await app.waitFor("id:group-editor");
  expect(app.value("id:group-name-input")).toBe("termlevel");
  for (const color of ["blue", "purple", "cyan", "orange", "yellow", "pink", "green", "gray", "red"]) {
    expect(app.count(`id:group-color-${color}`)).toBe(1);
  }
  await app.press("id:group-color-red");
  expect(app.shows("id:group-editor")).toBe(true);
  expect(app.viewStyle("id:group-termlevel")?.backgroundColor).toBe("#e8616fff");
  await app.clear("id:group-name-input");
  await app.type("id:group-name-input", "Release");
  // The title uses the theme foreground on every group color.
  expect(app.spanStyle("id:group-termlevel >> text:Release").color).toBe(before);
  await app.keyboard.press("escape");
  expect(app.shows("id:group-editor")).toBe(false);
  await app.waitFor("text:group-editor-retains-output");

  await app.press("id:toggle-sidebar");
  expect(app.shows("id:group-termlevel >> text:R")).toBe(true);
  await app.press("id:toggle-sidebar");
  await app.press("id:titlebar-new-terminal");
  expect(app.shows("id:group-editor")).toBe(false);
  expect(app.shows("id:tab-tab-1")).toBe(true);
  await app.press("id:group-termlevel");
  expect(app.shows("id:tab-tab-1")).toBe(false);
  await app.press("id:group-termlevel");
  await app.press("id:tab-prototype");
  await app.waitFor("text:group-editor-retains-output");
  expect(app.count("id:terminal-prototype")).toBe(1);
});

test("the group editor opens from the compact rail and closes with Escape", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await app.press("id:toggle-sidebar");
  await app.rightClick("id:group-termlevel");
  await app.waitFor("id:group-editor");
  await app.press("id:group-color-gray");
  expect(app.shows("id:group-editor")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:group-editor")).toBe(false);
  await app.press("id:group-termlevel");
  expect(app.shows("id:group-editor")).toBe(false);
  await app.press("id:toggle-sidebar");
  expect(app.count("id:terminal-prototype")).toBe(1);
});

test("compact rail clears the top-left rounded panel corner for the first group guide", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  try {
    await app.press("id:toggle-sidebar");
    const panel = app.layout("id:sidebar-panel");
    const home = app.layout("id:ungrouped-section");
    expect(panel).not.toBeNull();
    expect(home).not.toBeNull();
    // At left: 2 inside a 12 pt radius-panel corner, the arc sits at 12 - sqrt(144 - 100) ≈ 5.37 pt;
    // the guide starts at home.y + 2, so it must clear the corner curve.
    const cornerYAtGuideX = 12 - Math.sqrt(12 * 12 - 10 * 10);
    expect(home!.y - panel!.y + 2).toBeGreaterThan(cornerYAtGuideX);
  } finally {
    app.dispose();
  }
});
