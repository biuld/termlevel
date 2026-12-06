import { expect, open, test } from "nsh/test";

test("macOS status bar dropdown clicks still work after terminal churn while menu is open", async () => {
  const app = await open("./tests/terminal/fixtures/TrayFixture.tsx", {
    platform: "macos", width: 1000, height: 700, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:tray-open");
    await app.waitUntil(() => app.texts().includes("ready"));

    // Capture the live NSStatusItem menu and begin AppKit menu tracking.
    await app.press("id:tray-open");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("open:tracking-began")));

    // Mutate runtime status, spinner title, and session count while the menu is open.
    await app.press("id:tray-churn");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("churn:2")));
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Clicking "Settings…" on the captured open menu must still fire its callback.
    await app.press("id:tray-click-settings");
    await app.waitFor("id:appearance-dark");
    await app.press("label:Close settings");

    // Once the post-close grace window finishes, the deferred tray update flushes.
    await new Promise((resolve) => setTimeout(resolve, 550));
    await app.press("id:tray-list");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("list:")));
    const listText = app.texts().find((t) => t.startsWith("list:")) ?? "";
    expect(listText).toContain("⠋ Spinning Agent");
    expect(listText).toContain("Terminal 2");
  } finally {
    try { await app.window("main").pressClose(); } catch (error) { if (!String(error).includes("the host left")) throw error; }
    app.dispose();
  }
});
