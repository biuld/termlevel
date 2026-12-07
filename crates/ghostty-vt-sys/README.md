# termlevel-ghostty-vt-sys

Raw FFI generated from official **libghostty-vt 1.0.2** headers, statically
linked to official verified **1.0.2** artifacts on macOS and Linux. Consumers
do not need bindgen, libclang, or a Ghostty source checkout.

## Platforms and build behavior

Supported targets:

- **macOS:** `aarch64-apple-darwin`, `x86_64-apple-darwin` (requires a macOS
  host with Xcode command line tools; no Zig required).
- **Linux:** `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`,
  `x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl` (builds
  `libghostty-vt.a` statically from the pinned 1.0.2 source and offline
  dependency tarballs with Zig 0.17.x, or links a pre-built static library via
  `GHOSTTY_VT_LIB_DIR`).

Other targets fail explicitly; there is no implicit fallback to a different ABI.

### macOS

On the first build, `build.rs` downloads the official XCFramework with HTTPS
`curl`, verifies its pinned SHA-256, and caches it in Cargo's `OUT_DIR`. It
extracts only the expected macOS library member, uses `lipo` to select the
**target** architecture, refreshes the archive index with `ranlib`, and links
statically.

### Linux

Ghostty 1.0.2 publishes source and offline Zig dependency tarballs rather than
prebuilt Linux binaries. On Linux targets, `build.rs`:

1. Resolves and SHA-256-verifies both `libghostty-vt-1.0.2.tar.gz` and
   `libghostty-vt-1.0.2-deps.tar.gz` (downloading them with HTTPS `curl` unless
   cached or overridden via environment variables).
2. Runs `zig build --system <deps> -Doptimize=ReleaseFast -Dcpu=baseline
   -Dtarget=<zig-target>` in an isolated `OUT_DIR` cache using Zig 0.17.x
   (`GHOSTTY_VT_ZIG`, `ZIG`, `<repo>/.tools/zig/zig`, or `zig` on `PATH`). Run
   `./scripts/bootstrap-zig` from the repository root to install pinned Zig
   0.17.0 with SHA-256 verification.
3. Caches the resulting static `libghostty-vt.a` (built with Ghostty's bundled
   `simdutf` and `Highway`, requiring no C++ standard library) under `OUT_DIR`
   and links it statically.

| Variable | Meaning |
| --- | --- |
| `GHOSTTY_VT_ARCHIVE` | Local path to `ghostty-vt-1.0.2.xcframework.zip` (macOS) or `libghostty-vt-1.0.2.tar.gz` (Linux), still SHA-256 verified |
| `GHOSTTY_VT_DEPS_ARCHIVE` | Local path to `libghostty-vt-1.0.2-deps.tar.gz` (Linux), still SHA-256 verified |
| `GHOSTTY_VT_OFFLINE=1` | Fail instead of downloading if a required archive is not cached |
| `CARGO_NET_OFFLINE=true` | Also disables this crate's download |
| `GHOSTTY_VT_ZIG` / `ZIG` | Path to a Zig 0.17.x binary for Linux source builds |
| `GHOSTTY_VT_ZIG_TARGET` | Optional Zig target override on Linux (e.g. `x86_64-linux-gnu.2.28`) |
| `GHOSTTY_VT_LIB_DIR` | Optional directory containing a pre-built static `libghostty-vt.a` on Linux (skips invoking Zig) |

Cargo's `--offline` flag alone controls Cargo registry access, not arbitrary
build scripts. Set `GHOSTTY_VT_OFFLINE=1` or `CARGO_NET_OFFLINE=true` for a
strict offline build:

```sh
# macOS offline build
GHOSTTY_VT_ARCHIVE=/path/to/ghostty-vt-1.0.2.xcframework.zip \
GHOSTTY_VT_OFFLINE=1 cargo build -p termlevel-ghostty-vt

# Linux offline build (with Zig 0.17.0 via ./scripts/bootstrap-zig or PATH)
GHOSTTY_VT_ARCHIVE=/path/to/libghostty-vt-1.0.2.tar.gz \
GHOSTTY_VT_DEPS_ARCHIVE=/path/to/libghostty-vt-1.0.2-deps.tar.gz \
GHOSTTY_VT_OFFLINE=1 cargo build -p termleveld
```

If a cached archive is corrupt, the build fails; remove it to download again.
No archive override bypasses SHA-256 verification.

## Provenance

- [Official installation instructions](https://lib.ghostty.org/vt/installing.html)
- [Official checksum manifest](https://release.files.ghostty.org/libghostty-vt/1.0.2/SHA256SUMS)
- macOS XCFramework: `https://release.files.ghostty.org/libghostty-vt/1.0.2/ghostty-vt-1.0.2.xcframework.zip`
  - SHA-256: `15477209ce86ad1c944f217e925c84acf796ecc51aba7a935aaa1a7769890bd6`
- Linux source tarball: `https://release.files.ghostty.org/libghostty-vt/1.0.2/libghostty-vt-1.0.2.tar.gz`
  - SHA-256: `1dcafa8a3357f3a6bbf4f2696e61de611400c5469518716793dfffd35f008b3e`
- Linux offline deps tarball: `https://release.files.ghostty.org/libghostty-vt/1.0.2/libghostty-vt-1.0.2-deps.tar.gz`
  - SHA-256: `c56156dbea82fdf71f13bf0d704cdf4393b6a04208d7f9691e0d7f60c7f9ca4d`
- Headers: copied unchanged from the official 1.0.2 release (`ghostty/`).
- Ghostty's MIT license is included as `LICENSE-GHOSTTY`.

`src/bindings.rs` is generated with **bindgen-cli 0.72.1**. `src/helpers.rs`
translates the three inline mode helpers and C macros bindgen cannot emit.
Maintainers can regenerate both from the checked-in headers:

```sh
python3 crates/ghostty-vt-sys/regenerate.py
```

Regeneration needs bindgen/libclang and Python; normal builds do not. The ABI
test compares key generated Rust layouts to these headers using Clang / `cc`.

Use the safe [termlevel-ghostty-vt](../ghostty-vt/README.md) wrapper where possible.
The raw API requires callers to honor allocation, tagged-union, thread,
callback and borrowed-buffer contracts documented in the bundled C headers.
