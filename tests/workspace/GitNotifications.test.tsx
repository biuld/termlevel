import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1000, height: 720, colorScheme: "dark" as const };

test("git notifications show semantic origin, repository context and navigate back to Git History", async () => {
  const app = await open("./fixtures/GitNotificationsFixture.tsx", options);
  try {
    await app.waitFor("id:notification-panel");
    expect(app.texts()).toContain("Git · Success");
    expect(app.texts()).toContain("Pull complete");
    expect(app.texts()).toContain("termlevel · master");
    expect(app.texts()).toContain("Git · Error");
    expect(app.texts()).toContain("Push failed");
    expect(app.texts()).toContain("Remote rejected non-fast-forward push.");
    expect(app.texts()).toContain("archive · main · Closed");
    await app.press("label:Open source of Pull complete");
    await app.waitFor("text:group-termlevel");
    await app.press("label:Dismiss Folder unavailable notification");
    await app.waitUntil(() => !app.texts().includes("The path no longer exists."));
  } finally {
    app.dispose();
  }
});
