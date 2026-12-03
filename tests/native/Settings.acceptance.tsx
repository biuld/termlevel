import { expect, open, test } from "nsh/test";

test("Sidebar moves right with its divider, hover overlay, and running terminal", async () => {
  const app = await open("./tests/terminal/fixtures/SettingsFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.type("id:session-panel", "printf 'SIDEBAR_%s\\n' BEFORE");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some((text) => text.includes("SIDEBAR_BEFORE")));
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(true);
    await app.drag("label:Resize terminal sidebar", { x: -48 });
    await app.screenshot("artifacts/sidebar-toggle-right-native.png");
    await app.press("id:settings");
    await app.press("id:sidebar-position-left");
    await app.press("label:Close settings");
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(false);
    await app.screenshot("artifacts/sidebar-toggle-left-native.png");
    await app.press("id:settings");
    await app.press("id:sidebar-position-right");
    await app.press("label:Close settings");
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(true);
    await app.press("id:toggle-sidebar");
    await app.hover("id:sidebar-panel");
    await app.waitFor("id:sidebar-heading");
    await app.screenshot("artifacts/sidebar-toggle-right-overlay-native.png");
    await app.hover("id:session-toolbar");
    await app.waitUntil(() => !app.shows("id:sidebar-heading"));
    await app.type("id:session-panel", "printf 'SIDEBAR_%s\\n' AFTER");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some((text) => text.includes("SIDEBAR_AFTER")));
    expect(app.texts().some((text) => text.includes("SIDEBAR_BEFORE"))).toBe(true);
  } finally {
    try { await app.window("main").pressClose(); } catch (error) { if (!String(error).includes("the host left")) throw error; }
    app.dispose();
  }
});

test("Appearance combines theme, indicator and interface font settings", async () => {
  const app = await open("./tests/terminal/fixtures/SettingsFixture.tsx", {
    platform: "macos", width: 1200, height: 780, colorScheme: "dark",
  });
  try {
    await app.press("id:settings");
    await app.waitFor("id:appearance-dark");
    expect(app.shows("id:settings-interface")).toBe(false);
    await app.screenshot("artifacts/settings-appearance-top.png");
    await app.press("id:working-indicator-vinyl");
    await app.scroll("id:settings-content", 600);
    await app.waitFor("id:ui-font-Georgia");
    await app.screenshot("artifacts/settings-appearance-fonts.png");
    await app.press("id:ui-font-Georgia");
    await app.press("id:settings-terminal");
    await app.screenshot("artifacts/settings-terminal-after-scroll.png");
    await app.press("id:settings-appearance");
    await app.screenshot("artifacts/settings-appearance-after-switch.png");
    await app.press("label:Close settings");
  } finally {
    try { await app.window("main").pressClose(); } catch (error) { if (!String(error).includes("the host left")) throw error; }
    app.dispose();
  }
});
