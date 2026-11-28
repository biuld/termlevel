import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 640, height: 520 };

test("CommitChangedFiles compacts Java package paths in tree view, separates filename and parent path in flat view, and persists the view mode", async () => {
  const app = await open("./fixtures/ChangedFilesFixture.tsx", options);
  try {
    await app.waitFor("text:mode:tree");
    // Compacted chain renders as one folder row instead of 6 nested folder rows.
    await app.waitFor("id:history-file-dir-src-main-java-com-example-enterprise-billing");
    expect(app.shows("id:history-file-dir-src")).toBe(false);
    expect(app.shows("id:history-file-dir-src-main")).toBe(false);
    await app.waitFor("id:history-file-dir-src-main-java-com-example-enterprise-billing-service");
    await app.waitFor("id:history-file-src-main-java-com-example-enterprise-billing-service-UserService-java");
    expect(app.shows("id:history-file-open-src-main-java-com-example-enterprise-billing-service-UserService-java")).toBe(false);

    // Child folder `service` sits one compact indent step past its compacted parent (not 6 levels deep).
    const parentRow = app.layout("id:history-file-dir-src-main-java-com-example-enterprise-billing")!;
    const fileRow = app.layout("id:history-file-src-main-java-com-example-enterprise-billing-service-UserService-java")!;
    const stats = app.layout("id:history-file-stats-src-main-java-com-example-enterprise-billing-service-UserService-java")!;
    expect(stats.x + stats.width).toBeLessThanOrEqual(fileRow.x + fileRow.width + 1);
    expect(parentRow.width).toBeGreaterThan(200);

    // Single-click in tree view selects without opening diff; double-click opens diff.
    await app.press("id:history-file-src-main-java-com-example-enterprise-billing-controller-UserController-java");
    expect(app.texts()).toContain("diff:");
    await app.press("id:history-file-src-main-java-com-example-enterprise-billing-controller-UserController-java");
    await app.waitFor("text:diff:src/main/java/com/example/enterprise/billing/controller/UserController.java");

    // Switch to flat list via settings: filename and parent path render separately and view mode persists across remount.
    expect(app.shows("id:history-file-view-toggle")).toBe(false);
    await app.press("id:toggle-view-mode");
    await app.waitFor("text:mode:list");
    expect(app.texts()).toContain("UserService.java");
    expect(app.texts()).toContain("src/main/java/com/example/enterprise/billing/service");
    expect(app.texts()).toContain("OldInvoice.java → Invoice.java");

    // Single-click in flat list selects without opening diff; double-click opens diff.
    await app.press("id:history-file-src-main-java-com-example-enterprise-billing-service-UserService-java");
    expect(app.texts()).toContain("diff:src/main/java/com/example/enterprise/billing/controller/UserController.java");
    await app.press("id:history-file-src-main-java-com-example-enterprise-billing-service-UserService-java");
    await app.waitFor("text:diff:src/main/java/com/example/enterprise/billing/service/UserService.java");

    await app.press("id:remount-browser");
    await app.waitFor("text:restored:list");
    expect(app.texts()).toContain("mode:list");
    expect(app.shows("id:history-file-dir-src-main-java-com-example-enterprise-billing")).toBe(false);
    await app.waitFor("id:history-file-src-main-java-com-example-enterprise-billing-service-UserService-java");
  } finally { app.dispose(); }
});
