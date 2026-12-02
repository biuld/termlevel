import { expect, open, test } from "nsh/test";

test("steady expanded non-Git directory and Markdown preview survive lifecycle and tab transitions", async () => {
  const app = await open("./fixtures/DirectoryWatchFixture.tsx", {
    platform: "macos", width: 1100, height: 850,
  });
  const root = app.texts().find((text) => text.startsWith("/tmp/termlevel-directory-watch-"))!;
  const command = async (text: string) => {
    await app.type("id:directory-shell", text);
    await app.keyboard.press("enter");
  };
  const batches = (kind: string) => Number(app.texts().find((text) => text.startsWith(`${kind}-batches:`))?.split(":")[1] ?? 0);
  try {
    expect(!!root).toBe(true);
    await command(`mkdir -p '${root}/src'; printf '# Initial preview\\n' > '${root}/src/existing.md'; printf 'DIR_%s\\n' READY`);
    await app.waitUntil(() => app.texts().some((text) => text.includes("DIR_READY")));
    await app.press("id:directory-release");
    await app.press("id:directory-show");
    await app.waitFor("id:directory-ready");
    await app.press("id:file-src");
    await app.waitFor("id:directory-child-ready");
    await app.waitFor("id:file-src-existing-md");
    await app.press("id:file-src-existing-md");
    await app.waitFor("id:directory-file-ready");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview >> text:Initial preview");

    for (const [index, state] of (["active", "inactive", "background", "active"] as const).entries()) {
      await app.setLifecycle(state);
      const beforeDir = batches("directory");
      const beforeFile = batches("file");
      await command(`printf '# Revision ${index}\\n' > '${root}/src/existing.md'; printf '# New ${index}\\n' > '${root}/src/new-${index}.md'`);
      await app.waitUntil(() => batches("directory") > beforeDir && batches("file") > beforeFile);
      if (state === "background") {
        expect(app.shows(`id:file-src-new-${index}-md`)).toBe(false);
        await app.setLifecycle("active");
      }
      await app.waitFor(`id:file-src-new-${index}-md`);
      await app.waitFor(`id:file-text-preview >> text:Revision ${index}`);
    }

    await app.press("id:file-src-new-0-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview >> text:New 0");
    await command(`printf '# Second tab updated\\n' > '${root}/src/new-0.md'; printf '# First tab updated\\n' > '${root}/src/existing.md'`);
    await app.waitFor("id:file-text-preview >> text:Second tab updated");
    await app.waitFor("id:file-src-existing-md");
    await app.press("id:file-src-existing-md");
    await app.waitFor("id:file-text-preview >> text:First tab updated");
  } finally {
    await app.setLifecycle("active");
    if (root && /^\/tmp\/termlevel-directory-watch-[a-zA-Z0-9_-]+$/.test(root)) {
      try {
        await command(`rm -f '${root}/src/existing.md' '${root}/src/new-0.md' '${root}/src/new-1.md' '${root}/src/new-2.md' '${root}/src/new-3.md'; rmdir '${root}/src' '${root}'; printf 'DIR_%s\\n' CLEANED`);
        await app.waitUntil(() => app.texts().some((text) => text.includes("DIR_CLEANED")));
      } catch { /* Always close the isolated test shell. */ }
    }
    app.dispose();
  }
});
