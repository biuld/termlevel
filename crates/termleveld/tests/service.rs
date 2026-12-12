//! Integration tests for `termleveld service` (systemd / launchd unit generation,
//! default remote-access registration, automatic pairing ticket minting, and idempotent uninstall).

use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
};

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("termleveld-{prefix}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn termleveld_bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

fn run_service(service_dir: &Path, iroh_dir: &Path, args: &[&str]) -> std::process::Output {
    let mut cmd = Command::new(termleveld_bin());
    cmd.arg("service")
        .args(args)
        .env("TERMLEVEL_SERVICE_DIR", service_dir)
        .env("TERMLEVEL_IROH_DIR", iroh_dir)
        .env("TERMLEVEL_SERVICE_NO_CTL", "1");
    cmd.output().expect("spawn termleveld service")
}

#[test]
fn service_print_renders_both_systemd_and_launchd_with_remote_by_default() {
    let tmp = TempDir::new("service-print");
    let state_dir = tmp.path().join("state");

    let systemd_out = run_service(
        tmp.path(),
        &state_dir,
        &[
            "print",
            "--format",
            "systemd",
            "--bin",
            "/usr/local/bin/termleveld",
            "--relay-url",
            "https://relay.example.com",
            "--system",
            "--user",
            "deploy",
        ],
    );
    assert!(
        systemd_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&systemd_out.stderr)
    );
    let unit = String::from_utf8_lossy(&systemd_out.stdout);
    assert!(unit.contains("[Unit]"));
    assert!(unit.contains("User=deploy"));
    assert!(unit.contains(
        "ExecStart=/usr/local/bin/termleveld daemon --foreground --remote --relay-url https://relay.example.com"
    ));
    assert!(unit.contains("WantedBy=multi-user.target"));

    let launchd_out = run_service(
        tmp.path(),
        &state_dir,
        &[
            "print",
            "--format",
            "launchd",
            "--bin",
            "/Applications/Termlevel.app/Contents/MacOS/termleveld",
            "--socket",
            "/tmp/custom/daemon.sock",
        ],
    );
    assert!(
        launchd_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&launchd_out.stderr)
    );
    let plist = String::from_utf8_lossy(&launchd_out.stdout);
    assert!(plist.contains("<string>com.termlevel.daemon</string>"));
    assert!(
        plist.contains("<string>/Applications/Termlevel.app/Contents/MacOS/termleveld</string>")
    );
    assert!(plist.contains("<string>--socket</string>"));
    assert!(plist.contains("<string>/tmp/custom/daemon.sock</string>"));
    assert!(plist.contains("<string>--remote</string>"));
}

#[test]
fn service_install_enables_remote_mints_ticket_and_uninstalls_idempotently() {
    let tmp = TempDir::new("service-lifecycle");
    let dir = tmp.path().join("units");
    let state_dir = tmp.path().join("state");

    // Status before install.
    let status0 = run_service(&dir, &state_dir, &["status", "--json"]);
    assert!(status0.status.success());
    let json0: serde_json::Value =
        serde_json::from_slice(&status0.stdout).expect("parse status0 json");
    assert_eq!(json0["installed"], false);
    assert_eq!(json0["host_id"].as_str().unwrap().len(), 64);
    assert_eq!(json0["authorized_peers"], 0);

    // Start before install fails cleanly.
    let start_missing = run_service(&dir, &state_dir, &["start"]);
    assert!(!start_missing.status.success());
    let start_err = String::from_utf8_lossy(&start_missing.stderr);
    assert!(start_err.contains("not installed"), "got: {start_err}");

    // Default install enables remote access and mints a `termlevel:v1:...` pairing ticket.
    let install = run_service(
        &dir,
        &state_dir,
        &[
            "install",
            "--relay-url",
            "https://relay.example.com",
            "--json",
        ],
    );
    assert!(
        install.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&install.stderr)
    );
    let install_json: serde_json::Value =
        serde_json::from_slice(&install.stdout).expect("parse install json");
    let unit_path = Path::new(install_json["unit_path"].as_str().expect("unit_path"));
    assert!(
        unit_path.exists(),
        "unit file should exist at {}",
        unit_path.display()
    );
    assert_eq!(install_json["remote_enabled"], true);
    assert_eq!(install_json["relay_url"], "https://relay.example.com");
    let ticket = install_json["pairing_ticket"]
        .as_str()
        .expect("pairing_ticket should be minted by default");
    assert!(ticket.starts_with("termlevel:v1:"), "got ticket: {ticket}");

    let content = fs::read_to_string(unit_path).expect("read unit file");
    assert!(content.contains("--foreground"));
    assert!(content.contains("--remote"));
    assert!(content.contains("https://relay.example.com"));

    // Status after install.
    let status1 = run_service(&dir, &state_dir, &["status", "--json"]);
    assert!(status1.status.success());
    let json1: serde_json::Value =
        serde_json::from_slice(&status1.stdout).expect("parse status1 json");
    assert_eq!(json1["installed"], true);

    // Reinstall with --no-remote removes --remote and skips ticket minting.
    let reinstall = run_service(
        &dir,
        &state_dir,
        &["install", "--no-remote", "--no-start", "--json"],
    );
    assert!(reinstall.status.success());
    let reinstall_json: serde_json::Value =
        serde_json::from_slice(&reinstall.stdout).expect("parse reinstall json");
    assert_eq!(reinstall_json["remote_enabled"], false);
    assert!(reinstall_json.get("pairing_ticket").is_none());
    let updated = fs::read_to_string(unit_path).expect("read updated unit file");
    assert!(!updated.contains("--remote"));
    assert!(!updated.contains("relay.example.com"));

    // Uninstall removes the definition.
    let uninstall = run_service(&dir, &state_dir, &["uninstall", "--json"]);
    assert!(
        uninstall.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&uninstall.stderr)
    );
    let uninstall_json: serde_json::Value =
        serde_json::from_slice(&uninstall.stdout).expect("parse uninstall json");
    assert_eq!(uninstall_json["removed"], true);
    assert!(!unit_path.exists());

    // Second uninstall (using `remove` alias) is idempotent.
    let uninstall2 = run_service(&dir, &state_dir, &["remove", "--json"]);
    assert!(uninstall2.status.success());
    let uninstall2_json: serde_json::Value =
        serde_json::from_slice(&uninstall2.stdout).expect("parse uninstall2 json");
    assert_eq!(uninstall2_json["removed"], false);

    // Status after uninstall.
    let status2 = run_service(&dir, &state_dir, &["status", "--json"]);
    assert!(status2.status.success());
    let json2: serde_json::Value =
        serde_json::from_slice(&status2.stdout).expect("parse status2 json");
    assert_eq!(json2["installed"], false);
}

#[test]
fn service_rejects_invalid_arguments() {
    let tmp = TempDir::new("service-invalid");
    let dir = tmp.path().join("units");
    let state_dir = tmp.path().join("state");

    assert!(
        !run_service(&dir, &state_dir, &["print", "--user", "alice"])
            .status
            .success()
    );
    assert!(
        !run_service(&dir, &state_dir, &["print", "--bin", "relative/termleveld"])
            .status
            .success()
    );
    assert!(
        !run_service(
            &dir,
            &state_dir,
            &["print", "--relay-url", "ftp://bad.example"]
        )
        .status
        .success()
    );
    assert!(
        !run_service(
            &dir,
            &state_dir,
            &[
                "print",
                "--no-remote",
                "--relay-url",
                "https://relay.example.com"
            ]
        )
        .status
        .success()
    );
}

#[test]
fn service_install_uses_stable_homebrew_opt_path_and_preserves_explicit_bin_symlink() {
    let tmp = TempDir::new("service-homebrew-install");
    let brew = tmp.path().join("brew");
    let units = tmp.path().join("units");
    let state_dir = tmp.path().join("state");

    let cellar_bin = brew.join("Cellar/termleveld/0.2.0/bin/termleveld");
    fs::create_dir_all(cellar_bin.parent().unwrap()).expect("create cellar bin dir");
    fs::hard_link(termleveld_bin(), &cellar_bin)
        .or_else(|_| fs::copy(termleveld_bin(), &cellar_bin).map(|_| ()))
        .expect("stage binary in simulated Homebrew Cellar");
    fs::create_dir_all(brew.join("opt")).expect("create opt dir");
    fs::create_dir_all(brew.join("bin")).expect("create bin dir");
    symlink("../Cellar/termleveld/0.2.0", brew.join("opt/termleveld")).expect("link opt");
    symlink(
        "../Cellar/termleveld/0.2.0/bin/termleveld",
        brew.join("bin/termleveld"),
    )
    .expect("link bin");

    let invoked_bin = brew.join("bin/termleveld");
    let install = Command::new(&invoked_bin)
        .args(["service", "install", "--no-ticket", "--json"])
        .env("TERMLEVEL_SERVICE_DIR", &units)
        .env("TERMLEVEL_IROH_DIR", &state_dir)
        .env("TERMLEVEL_SERVICE_NO_CTL", "1")
        .output()
        .expect("run simulated homebrew termleveld service install");
    assert!(
        install.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&install.stderr)
    );

    let install_json: serde_json::Value =
        serde_json::from_slice(&install.stdout).expect("parse install json");
    let unit_path = Path::new(install_json["unit_path"].as_str().expect("unit_path"));
    let content = fs::read_to_string(unit_path).expect("read installed service unit");

    let expected_opt = brew
        .canonicalize()
        .expect("canonical brew")
        .join("opt/termleveld/bin/termleveld");
    assert!(
        content.contains(&expected_opt.display().to_string()),
        "expected stable opt path {} in:\n{content}",
        expected_opt.display()
    );
    assert!(
        !content.contains("Cellar/termleveld/0.2.0"),
        "unit should not pin versioned Cellar path:\n{content}"
    );

    // Explicit --bin preserves the caller-supplied symlink verbatim.
    let print = run_service(
        &units,
        &state_dir,
        &["print", "--bin", invoked_bin.to_str().unwrap()],
    );
    assert!(print.status.success());
    let printed = String::from_utf8_lossy(&print.stdout);
    assert!(
        printed.contains(&invoked_bin.display().to_string()),
        "explicit --bin symlink should be preserved in:\n{printed}"
    );
}

#[test]
fn service_restart_migrates_stale_homebrew_cellar_path_in_place() {
    let tmp = TempDir::new("service-homebrew-migrate");
    let brew = tmp.path().join("brew");
    let units = tmp.path().join("units");
    let state_dir = tmp.path().join("state");

    // Simulate an upgraded 0.3.0 keg whose opt/termleveld points to 0.3.0, while 0.2.0 is gone.
    let new_bin = brew.join("Cellar/termleveld/0.3.0/bin/termleveld");
    fs::create_dir_all(new_bin.parent().unwrap()).expect("create 0.3.0 cellar bin dir");
    fs::write(&new_bin, b"v3").expect("write 0.3.0 binary placeholder");
    fs::create_dir_all(brew.join("opt")).expect("create opt dir");
    symlink("../Cellar/termleveld/0.3.0", brew.join("opt/termleveld")).expect("link opt");

    let stale_cellar = brew.join("Cellar/termleveld/0.2.0/bin/termleveld");
    let install = run_service(
        &units,
        &state_dir,
        &[
            "install",
            "--bin",
            stale_cellar.to_str().unwrap(),
            "--relay-url",
            "https://relay.example.com",
            "--no-ticket",
            "--json",
        ],
    );
    assert!(
        install.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&install.stderr)
    );
    let install_json: serde_json::Value =
        serde_json::from_slice(&install.stdout).expect("parse install json");
    let unit_path = Path::new(install_json["unit_path"].as_str().expect("unit_path"));
    let before = fs::read_to_string(unit_path).expect("read legacy unit");
    assert!(before.contains("Cellar/termleveld/0.2.0/bin/termleveld"));

    let restart = run_service(&units, &state_dir, &["restart"]);
    assert!(
        restart.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&restart.stderr)
    );
    let stdout = String::from_utf8_lossy(&restart.stdout);
    let expected_opt = brew.join("opt/termleveld/bin/termleveld");
    assert!(
        stdout.contains(&format!(
            "Updated service binary path to {}.",
            expected_opt.display()
        )),
        "expected migration notice in stdout, got: {stdout}"
    );

    let after = fs::read_to_string(unit_path).expect("read migrated unit");
    assert!(
        after.contains(&expected_opt.display().to_string()),
        "expected migrated opt path in:\n{after}"
    );
    assert!(!after.contains("Cellar/termleveld/0.2.0"));
    assert!(after.contains("--remote"));
    assert!(after.contains("https://relay.example.com"));
}
