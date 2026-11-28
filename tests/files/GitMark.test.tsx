import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 720 };

test("a listed root directory and file pick up Git and gitignore marks when status arrives later", async () => {
  const app = await open("./fixtures/GitMarkFixture.tsx", options);
  try {
    await app.waitFor("id:file-src");
    await app.waitFor("id:file-target");
    await app.waitFor("id:file-new-ts");
    await app.waitFor("id:file-readme-md");
    expect(app.shows("label:src, modified")).toBe(false);
    expect(app.shows("label:readme.md, modified")).toBe(false);
    expect(app.shows("label:target, ignored")).toBe(false);

    await app.press("id:release-git");
    await app.waitFor("label:src, modified");
    await app.waitFor("label:readme.md, modified");
    await app.waitFor("label:new.ts, added");
    await app.waitFor("label:target, ignored");
    expect(app.shows("id:file-folder-src")).toBe(false);
    expect(app.shows("id:file-status-readme-md")).toBe(false);
    expect(app.texts()).not.toContain("M");
    expect(app.texts()).not.toContain("?");

    // Expanding an ignored folder dims its descendants via ancestor propagation.
    await app.press("id:file-target");
    await app.waitFor("id:file-target-debug");
    await app.waitFor("label:debug, ignored");
  } finally {
    app.dispose();
  }
});
