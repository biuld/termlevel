import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1000, height: 720, colorScheme: "dark" as const };

test("transfers appear inside the notification center with bell progress and inline actions", async () => {
  const app = await open("./fixtures/TransferNotificationsFixture.tsx", options);
  try {
    // Bell shows both active progress bar and unseen indicator before opening.
    await app.waitFor("id:notifications");
    expect(app.shows("id:transfers-overlay")).toBe(false);
    expect(app.shows("id:notifications-transfer-progress")).toBe(true);
    expect(app.shows("id:notifications-unread")).toBe(true);

    // Opening the notification center marks transfers seen and shows transfer rows above notices.
    await app.press("id:notifications");
    await app.waitFor("id:notification-panel");
    expect(app.shows("id:notifications-unread")).toBe(false);
    expect(app.shows("id:transfer-row-xfer-1")).toBe(true);
    expect(app.shows("id:transfer-progress-xfer-1")).toBe(true);
    expect(app.shows("id:transfer-row-xfer-2")).toBe(true);
    expect(app.shows("id:transfer-row-xfer-3")).toBe(true);
    expect(app.texts()).toContain("prod-box · Transfer · Uploading");
    expect(app.texts()).toContain("assets + 2 more");
    expect(app.texts()).toContain("prod-box · Transfer · Downloaded");
    expect(app.texts()).toContain("backup.tar.gz");
    expect(app.texts()).toContain("prod-box · Transfer · Upload failed");
    expect(app.texts()).toContain("Connection reset by peer");

    // Reveal in Finder and Retry trigger the corresponding store actions.
    await app.press("id:transfer-reveal-xfer-2");
    await app.waitFor("text:reveal:/Users/test/Downloads/backup.tar.gz");
    await app.press("id:transfer-retry-xfer-3");
    await app.waitFor("text:retry:xfer-3");

    // Clear all clears finished transfers and notices while preserving the active transfer.
    await app.press("id:notifications-clear");
    await app.waitUntil(() => !app.shows("id:transfer-row-xfer-2") && !app.shows("id:transfer-row-xfer-3"));
    expect(app.shows("id:transfer-row-xfer-1")).toBe(true);
    expect(app.shows("id:notification-app-info")).toBe(false);

    // Cancelling the active transfer removes the bell progress indicator, then Clear all empties the panel.
    await app.press("id:transfer-cancel-xfer-1");
    await app.waitUntil(() => !app.shows("id:notifications-transfer-progress"));
    await app.press("id:notifications-clear");
    await app.waitFor("id:notifications-empty");
  } finally {
    app.dispose();
  }
});
