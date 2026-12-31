#!/usr/bin/env python3
"""Read-only upstream version audit for Termlevel's foundational components.

Reads current versions directly from repository manifests/scripts/Cargo.lock
and queries crates.io, GitHub Releases/Tags, Ghostty, Zig, and npm to produce
an actionable upgrade report (markdown or --json).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
import tomllib
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = "termlevel-dependency-upgrade/1.0"


def fetch_json(url: str) -> dict | list:
    req = urllib.request.Request(
        url, headers={"User-Agent": UA, "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        return {"_error": str(exc)}


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except Exception as exc:
        return f"ERROR: {exc}"


def parse_local_versions(root: pathlib.Path) -> dict:
    # NSH CLI pin from scripts/bootstrap
    boot = (root / "scripts/bootstrap").read_text(encoding="utf-8")
    nsh_cli = re.search(r"^version=v([0-9]+\.[0-9]+\.[0-9]+[^\s]*)$", boot, re.M)

    # Zig pin from scripts/bootstrap-zig
    zig_sh = (root / "scripts/bootstrap-zig").read_text(encoding="utf-8")
    zig_ver = re.search(r"^version=([0-9]+\.[0-9]+\.[0-9]+[^\s]*)$", zig_sh, re.M)

    # libghostty-vt pin from crates/ghostty-vt-sys/build.rs
    ghostty_rs = (root / "crates/ghostty-vt-sys/build.rs").read_text(encoding="utf-8")
    ghostty_ver = re.search(r'^const VERSION: &str = "([^"]+)";', ghostty_rs, re.M)

    # OpenMono Nerd font manifest
    font_manifest = json.loads(
        (root / "assets/fonts/manifest.json").read_text(encoding="utf-8")
    )
    openmono_ver = font_manifest["sources"][0]["version"]

    # Material Icon Theme manifest
    icon_manifest = json.loads(
        (root / "assets/icons/material/manifest.json").read_text(encoding="utf-8")
    )
    material_ver = icon_manifest["version"]

    # Direct external Rust dependencies across all workspace manifests
    manifests = [root / "Cargo.toml", *sorted((root / "crates").glob("*/Cargo.toml"))]
    direct_crates: dict[str, str] = {}
    for mf in manifests:
        data = tomllib.loads(mf.read_text(encoding="utf-8"))
        sections = [
            data.get("dependencies", {}),
            data.get("build-dependencies", {}),
            data.get("dev-dependencies", {}),
        ]
        for target_cfg in data.get("target", {}).values():
            sections.append(target_cfg.get("dependencies", {}))
            sections.append(target_cfg.get("build-dependencies", {}))
            sections.append(target_cfg.get("dev-dependencies", {}))
        for sec in sections:
            for name, spec in sec.items():
                if isinstance(spec, dict) and "path" in spec:
                    continue
                req = spec if isinstance(spec, str) else spec.get("version", "")
                if req:
                    direct_crates[name] = req

    # Locked versions from Cargo.lock
    lock = tomllib.loads((root / "Cargo.lock").read_text(encoding="utf-8"))
    locked: dict[str, list[str]] = {}
    for pkg in lock.get("package", []):
        if pkg["name"] in direct_crates:
            locked.setdefault(pkg["name"], []).append(pkg["version"])

    msrv = (
        tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8"))
        .get("workspace", {})
        .get("package", {})
        .get("rust-version", "unknown")
    )

    return {
        "nsh_cli": nsh_cli.group(1) if nsh_cli else "unknown",
        "zig": zig_ver.group(1) if zig_ver else "unknown",
        "libghostty_vt": ghostty_ver.group(1) if ghostty_ver else "unknown",
        "openmono_nerd": openmono_ver,
        "material_icons": material_ver,
        "rust_msrv": msrv,
        "direct_crates": direct_crates,
        "locked_crates": {k: sorted(set(v)) for k, v in locked.items()},
    }


def check_crate(name: str) -> tuple[str, dict]:
    data = fetch_json(f"https://crates.io/api/v1/crates/{name}")
    if not isinstance(data, dict) or "_error" in data:
        return name, {"error": str(data)}
    crate = data.get("crate", {})
    latest = crate.get("max_stable_version") or crate.get("max_version")
    published = ""
    for v in data.get("versions", []):
        if v.get("num") == latest:
            published = (v.get("created_at") or "")[:10]
            break
    return name, {
        "latest": latest,
        "published": published,
        "repository": crate.get("repository") or "",
    }


def check_gh_latest(repo: str) -> dict:
    data = fetch_json(f"https://api.github.com/repos/{repo}/releases/latest")
    if not isinstance(data, dict) or "_error" in data:
        return {"error": str(data)}
    return {
        "latest": (data.get("tag_name") or "").lstrip("v"),
        "tag": data.get("tag_name") or "",
        "published": (data.get("published_at") or "")[:10],
        "url": data.get("html_url") or "",
    }


def check_ghostty_vt() -> dict:
    tags = fetch_json("https://api.github.com/repos/ghostty-org/ghostty/tags?per_page=30")
    vt_tags = []
    if isinstance(tags, list):
        vt_tags = [
            t["name"].removeprefix("vt-")
            for t in tags
            if isinstance(t, dict) and str(t.get("name", "")).startswith("vt-")
        ]
    html = fetch_text("https://lib.ghostty.org/vt/installing.html")
    page_vers = sorted(
        set(re.findall(r"libghostty-vt/([0-9]+\.[0-9]+\.[0-9]+[^\s\"'/]*)", html))
    )
    latest = vt_tags[0] if vt_tags else (page_vers[-1] if page_vers else "unknown")
    return {"latest": latest, "vt_tags": vt_tags[:5], "installing_page": page_vers}


def check_zig() -> dict:
    data = fetch_json("https://ziglang.org/download/index.json")
    if not isinstance(data, dict) or "_error" in data:
        return {"error": str(data)}
    stable = [
        (k, v.get("date", ""))
        for k, v in data.items()
        if k != "master" and isinstance(v, dict)
    ]
    if not stable:
        return {"latest": "unknown", "published": ""}
    return {"latest": stable[0][0], "published": stable[0][1]}


def check_npm(pkg: str) -> dict:
    data = fetch_json(f"https://registry.npmjs.org/{pkg}/latest")
    if not isinstance(data, dict) or "_error" in data:
        return {"error": str(data)}
    return {"latest": data.get("version") or "unknown"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of markdown")
    parser.add_argument(
        "--root",
        type=pathlib.Path,
        default=pathlib.Path.cwd(),
        help="Repository root (default: cwd)",
    )
    args = parser.parse_args()

    root = args.root.resolve()
    local = parse_local_versions(root)

    upstream: dict = {"crates": {}}
    with ThreadPoolExecutor(max_workers=8) as ex:
        f_nsh = ex.submit(check_gh_latest, "longbridge/nsh")
        f_openmono = ex.submit(check_gh_latest, "anomalyco/openmono")
        f_rust = ex.submit(check_gh_latest, "rust-lang/rust")
        f_ghostty = ex.submit(check_ghostty_vt)
        f_zig = ex.submit(check_zig)
        f_mit = ex.submit(check_npm, "material-icon-theme")
        crate_futs = [ex.submit(check_crate, c) for c in sorted(local["direct_crates"])]

        upstream["nsh_cli"] = f_nsh.result()
        upstream["openmono_nerd"] = f_openmono.result()
        upstream["rust"] = f_rust.result()
        upstream["libghostty_vt"] = f_ghostty.result()
        upstream["zig"] = f_zig.result()
        upstream["material_icons"] = f_mit.result()
        for f in crate_futs:
            name, info = f.result()
            upstream["crates"][name] = info

    report = {"local": local, "upstream": upstream}
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0

    print("## Foundational Components\n")
    print("| Component | Current | Latest | Published | Status |")
    print("|---|---|---|---|---|")
    rows = [
        ("NSH CLI", local["nsh_cli"], upstream["nsh_cli"].get("latest", "?"), upstream["nsh_cli"].get("published", ""), False),
        ("libghostty-vt", local["libghostty_vt"], upstream["libghostty_vt"].get("latest", "?"), "", False),
        ("merman", ",".join(local["locked_crates"].get("merman", [])), upstream["crates"].get("merman", {}).get("latest", "?"), upstream["crates"].get("merman", {}).get("published", ""), False),
        ("OpenMono Nerd", local["openmono_nerd"], upstream["openmono_nerd"].get("latest", "?"), upstream["openmono_nerd"].get("published", ""), False),
        ("Material Icon Theme", local["material_icons"], upstream["material_icons"].get("latest", "?"), "", False),
        ("Zig (Linux ghostty)", local["zig"], upstream["zig"].get("latest", "?"), upstream["zig"].get("published", ""), False),
        ("Rust stable (MSRV)", local["rust_msrv"], upstream["rust"].get("latest", "?"), upstream["rust"].get("published", ""), True),
    ]
    for name, cur, lat, pub, info_only in rows:
        if lat in ("?", "unknown", ""):
            status = "CHECK FAILED (offline/error)"
        elif info_only:
            status = "informational"
        elif cur == lat:
            status = "up-to-date"
        else:
            status = "UPDATE AVAILABLE"
        print(f"| {name} | `{cur}` | `{lat}` | {pub} | {status} |")

    print("\n## Direct Cargo Crates With Updates\n")
    print("| Crate | Requirement | Locked | Latest | Published |")
    print("|---|---|---|---|---|")
    any_crate = False
    for name in sorted(local["direct_crates"]):
        req = local["direct_crates"][name]
        locked = local["locked_crates"].get(name, [])
        info = upstream["crates"].get(name, {})
        lat = info.get("latest", "?")
        if lat and lat != "?" and lat not in locked:
            any_crate = True
            print(f"| `{name}` | `{req}` | `{','.join(locked)}` | `{lat}` | {info.get('published', '')} |")
    if not any_crate:
        print("| _(none)_ | — | — | — | — |")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
