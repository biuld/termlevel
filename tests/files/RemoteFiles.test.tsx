import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 720 };

test("remote Files panel previews remote media, edits text, and gates local-only desktop actions", async () => {
  const app = await open("./fixtures/RemoteFilesFixture.tsx", options);
  try {
    // Remote image still renders via previewUrl (backed by ReadBytes + local temp cache in production).
    await app.press("id:file-photo-png");
    await app.waitFor("id:file-image-preview");

    // Remote binary file shows remote-specific copy and hides local Open with default app.
    await app.press("id:file-archive-bin");
    await app.waitFor("text:This binary file cannot be edited on a remote host.");
    expect(app.shows("id:files-open-with")).toBe(false);

    // Context menu omits Reveal in Finder, Open with default app, and Move to Trash.
    await app.rightClick("id:file-readme-txt");
    const labels = (app.menu() ?? []).map((item) => item.label);
    expect(labels).toContain("Open terminal here");
    expect(labels).toContain("Copy path");
    expect(labels).not.toContain("Reveal in Finder");
    expect(labels).not.toContain("Open with default app");
    expect(labels).not.toContain("Move to Trash");
    await app.closeMenu();

    // Remote text editing and saving work normally.
    await app.press("id:file-readme-txt");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "!");
    await app.press("id:files-save");
    await app.waitFor("text:readme.txt:!hello remote");
  } finally { app.dispose(); }
});
