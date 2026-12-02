import { expect, open, test } from "nsh/test";

test("real files created in an expanded folder survive subscription setup and hidden updates", async () => {
  const app = await open("./fixtures/DirectoryWatchFixture.tsx", {
    platform: "macos", width: 1100, height: 850,
  });
  const root = app.texts().find((text) => text.startsWith("/tmp/termlevel-directory-watch-"))!;
  const command = async (text: string) => {
    await app.type("id:directory-shell", text);
    await app.keyboard.press("enter");
  };
  try {
    expect(!!root).toBe(true);
    await command(`mkdir -p '${root}/src'; printf 'DIR_%s\\n' READY`);
    await app.waitUntil(() => app.texts().some((text) => text.includes("DIR_READY")));
    await app.press("id:directory-show");
    await app.waitFor("id:directory-ready");
    await app.press("id:file-src");
    await app.waitFor("id:directory-pending");
    await app.waitFor("text:Empty folder");
    await command(`touch '${root}/src/during.md'`);
    await app.waitFor("id:directory-observed");
    await app.press("id:directory-release");
    await app.waitFor("id:file-src-during-md");

    await command(`touch '${root}/src/after.md'`);
    await app.waitFor("id:file-src-after-md");
    await app.press("id:directory-visible");
    await command(`touch '${root}/src/hidden.md'; printf 'DIR_%s\\n' HIDDEN`);
    await app.waitUntil(() => app.texts().some((text) => text.includes("DIR_HIDDEN")));
    await app.press("id:directory-visible");
    await app.waitFor("id:file-src-hidden-md");
  } finally {
    if (root && /^\/tmp\/termlevel-directory-watch-[a-zA-Z0-9_-]+$/.test(root)) {
      try {
        await command(`rm -f '${root}/src/during.md' '${root}/src/after.md' '${root}/src/hidden.md'; rmdir '${root}/src' '${root}'; printf 'DIR_%s\\n' CLEANED`);
        await app.waitUntil(() => app.texts().some((text) => text.includes("DIR_CLEANED")));
      } catch { /* The fixture still closes its isolated session on teardown. */ }
    }
    app.dispose();
  }
});
