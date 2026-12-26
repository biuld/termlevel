import { expect, open, test } from "nsh/test";

test("macOS status bar dropdown refreshes immediately via onMenuOpen and dispatches actions", async () => {
  const app = await open("./tests/terminal/fixtures/TrayFixture.tsx", {
    platform: "macos", width: 1000, height: 700, colorScheme: "dark",
  });
  try {
    await app.waitFor("id:tray-churn");
    await app.waitUntil(() => app.texts().includes("ready"));

    // Mutate runtime status, spinner title, and session count in the background.
    await app.press("id:tray-churn");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("churn:2")));

    // Opening the tray menu via NSH 0.11's onMenuOpen refreshes immediately with zero debounce wait.
    await app.press("id:tray-list");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("list:")));
    const listText = app.texts().find((t) => t.startsWith("list:")) ?? "";
    expect(listText).toContain("⠋ Spinning Agent");
    expect(listText).toContain("Terminal 2");

    // Clicking "Settings…" on the freshly opened tray menu opens Settings.
    await app.press("id:tray-click-settings");
    await app.waitFor("id:appearance-dark");
    await app.press("label:Close settings");
  } finally {
    try { await app.window("main").pressClose(); } catch (error) { if (!String(error).includes("the host left")) throw error; }
    app.dispose();
  }
});
