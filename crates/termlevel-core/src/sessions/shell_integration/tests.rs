use super::*;
use crate::{bridge::ClipboardRouter, notifications::NotificationStore, sessions::Session};
use std::{
    sync::Arc,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::broadcast;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("termlevel-si-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir.canonicalize().unwrap_or(dir))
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

fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if pred() {
            return true;
        }
        thread::sleep(Duration::from_millis(25));
    }
    pred()
}

fn find_shell(candidates: &[&str]) -> Option<PathBuf> {
    for path in candidates {
        let p = Path::new(path);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }
    None
}

fn start_shell_session(
    id: &str,
    cwd: &Path,
    home: &Path,
    shell: PathBuf,
    integrate: bool,
) -> Arc<Session> {
    let (tx, _rx) = broadcast::channel(64);
    let mut cmd = build_integrated_command(shell, integrate);
    cmd.env("HOME", home.to_string_lossy().as_ref());
    // Isolate fish/xdg config & data inside the temp home without stripping our prepended XDG_DATA_DIRS.
    cmd.env(
        "XDG_CONFIG_HOME",
        home.join(".config").to_string_lossy().as_ref(),
    );
    cmd.env(
        "XDG_DATA_HOME",
        home.join(".local/share").to_string_lossy().as_ref(),
    );
    Session::start(
        id.into(),
        cwd.to_string_lossy().into_owned(),
        cmd,
        (None, None),
        200,
        None,
        Arc::new(NotificationStore::default()),
        Arc::new(ClipboardRouter::default()),
        tx,
    )
    .expect("start integrated shell session")
}

#[test]
fn detects_supported_shells_and_ignores_others() {
    assert_eq!(
        ShellKind::detect(Path::new("/bin/zsh")),
        Some(ShellKind::Zsh)
    );
    assert_eq!(ShellKind::detect(Path::new("-zsh")), Some(ShellKind::Zsh));
    assert_eq!(
        ShellKind::detect(Path::new("/usr/local/bin/bash")),
        Some(ShellKind::Bash)
    );
    assert_eq!(
        ShellKind::detect(Path::new("/opt/homebrew/bin/fish")),
        Some(ShellKind::Fish)
    );
    assert_eq!(ShellKind::detect(Path::new("/bin/sh")), None);
    assert_eq!(ShellKind::detect(Path::new("/usr/bin/env")), None);
}

#[test]
fn decode_pwd_accepts_localhost_empty_and_local_hostname_and_rejects_remote() {
    use crate::sessions::events::decode_pwd;

    assert_eq!(
        decode_pwd("file://localhost/tmp/dir%20with%20spaces").as_deref(),
        Some("/tmp/dir with spaces")
    );
    assert_eq!(
        decode_pwd("file:///tmp/dir%20with%20spaces").as_deref(),
        Some("/tmp/dir with spaces")
    );
    assert_eq!(decode_pwd("file://remote.example.invalid/tmp"), None);

    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
        if rc == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            let host = String::from_utf8_lossy(&buf[..end]).trim().to_owned();
            if !host.is_empty() {
                let raw = format!("file://{host}/tmp/fish%20space%20dir");
                assert_eq!(decode_pwd(&raw).as_deref(), Some("/tmp/fish space dir"));
            }
        }
    }
}

#[test]
fn zsh_integration_emits_osc133_osc7_and_preserves_user_zshrc_and_zdotdir() {
    let Some(zsh) = find_shell(&["/bin/zsh", "/usr/bin/zsh"]) else {
        return;
    };
    let home = TempDir::new("zsh-home");
    let target = home.path().join("dir with spaces");
    fs::create_dir_all(&target).unwrap();
    fs::write(home.path().join(".zshrc"), "export USER_ZSHRC_LOADED=yes\n").unwrap();

    let session = start_shell_session("si-zsh", home.path(), home.path(), zsh.clone(), true);
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.at_prompt && matches!(info.shell_phase.as_str(), "prompt" | "input")
        }),
        "zsh never reached OSC 133 prompt: {:?}",
        session.info()
    );

    let marker_file = home.path().join("zsh-check.txt");
    let script = format!(
        "printf 'rc=%s|zdot=%s\\n' \"$USER_ZSHRC_LOADED\" \"${{ZDOTDIR:-unset}}\" > '{}'; cd '{}' && (exit 7)\n",
        marker_file.display(),
        target.display(),
    );
    session.input(script.as_bytes());

    let expected_cwd = target.to_string_lossy().into_owned();
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.last_exit_code == Some(7)
                && info.current_cwd.as_deref() == Some(expected_cwd.as_str())
                && info.at_prompt
                && info
                    .last_command
                    .as_deref()
                    .is_some_and(|c| c.contains("exit 7"))
        }),
        "zsh did not report exit 7, OSC 7 cwd, and command: {:?}",
        session.info()
    );

    let marker = fs::read_to_string(&marker_file).expect("marker file written by zsh");
    assert_eq!(marker.trim(), "rc=yes|zdot=unset");
    session.close();

    // Opt-out leaves zsh unintegrated in an empty HOME.
    let plain_home = TempDir::new("zsh-optout");
    let plain = start_shell_session(
        "si-zsh-off",
        plain_home.path(),
        plain_home.path(),
        zsh,
        false,
    );
    plain.input(b"printf 'PLAIN_OK\\n'\n");
    thread::sleep(Duration::from_millis(300));
    assert_eq!(plain.info().shell_phase, "unknown");
    plain.close();
}

#[test]
fn bash_integration_emits_osc133_osc7_and_preserves_user_profile() {
    let Some(bash) = find_shell(&["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"]) else {
        return;
    };
    let home = TempDir::new("bash-home");
    let target = home.path().join("bash space dir");
    fs::create_dir_all(&target).unwrap();
    fs::write(
        home.path().join(".bash_profile"),
        "export USER_BASH_PROFILE_LOADED=yes\nPROMPT_COMMAND='USER_PC_RAN=1'\n",
    )
    .unwrap();

    let session = start_shell_session("si-bash", home.path(), home.path(), bash, true);
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.at_prompt && matches!(info.shell_phase.as_str(), "prompt" | "input")
        }),
        "bash never reached OSC 133 prompt: {:?}",
        session.info()
    );

    let marker_file = home.path().join("bash-check.txt");
    let script = format!(
        "printf 'prof=%s|pc=%s\\n' \"$USER_BASH_PROFILE_LOADED\" \"$USER_PC_RAN\" > '{}'; cd '{}' && (exit 5)\n",
        marker_file.display(),
        target.display(),
    );
    session.input(script.as_bytes());

    let expected_cwd = target.to_string_lossy().into_owned();
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.last_exit_code == Some(5)
                && info.current_cwd.as_deref() == Some(expected_cwd.as_str())
                && info.at_prompt
                && info
                    .last_command
                    .as_deref()
                    .is_some_and(|c| c.contains("printf"))
        }),
        "bash did not report exit 5, OSC 7 cwd, and command: {:?}",
        session.info()
    );

    let marker = fs::read_to_string(&marker_file).expect("marker file written by bash");
    assert_eq!(marker.trim(), "prof=yes|pc=1");
    session.close();
}

#[test]
fn fish_integration_emits_osc133_osc7_and_preserves_user_config() {
    let Some(fish) = find_shell(&[
        "/opt/homebrew/bin/fish",
        "/usr/local/bin/fish",
        "/usr/bin/fish",
    ]) else {
        return;
    };
    let home = TempDir::new("fish-home");
    let target = home.path().join("fish space dir");
    fs::create_dir_all(&target).unwrap();
    let fish_conf = home.path().join(".config/fish");
    fs::create_dir_all(&fish_conf).unwrap();
    fs::write(
        fish_conf.join("config.fish"),
        "set -gx USER_FISH_CONFIG_LOADED yes\n",
    )
    .unwrap();

    let session = start_shell_session("si-fish", home.path(), home.path(), fish, true);
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.at_prompt && matches!(info.shell_phase.as_str(), "prompt" | "input")
        }),
        "fish never reached OSC 133 prompt: {:?}",
        session.info()
    );

    let marker_file = home.path().join("fish-check.txt");
    let script = format!(
        "printf 'fish=%s|loaded=%s\\n' \"$USER_FISH_CONFIG_LOADED\" \"$__termlevel_fish_loaded\" > '{}'; cd '{}'; sh -c 'exit 9'\n",
        marker_file.display(),
        target.display(),
    );
    session.input(script.as_bytes());

    let expected_cwd = target.to_string_lossy().into_owned();
    assert!(
        wait_until(Duration::from_secs(5), || {
            let info = session.info();
            info.last_exit_code == Some(9)
                && info.current_cwd.as_deref() == Some(expected_cwd.as_str())
                && info.at_prompt
                && info
                    .last_command
                    .as_deref()
                    .is_some_and(|c| c.contains("exit 9"))
        }),
        "fish did not report exit 9, OSC 7 cwd, and command: {:?}",
        session.info()
    );

    let marker = fs::read_to_string(&marker_file).expect("marker file written by fish");
    assert_eq!(marker.trim(), "fish=yes|loaded=1");
    session.close();
}

#[test]
fn env_name_validation_accepts_posix_and_rejects_invalid() {
    assert!(is_valid_env_name("FOO"));
    assert!(is_valid_env_name("_BAR_123"));
    assert!(is_valid_env_name("a"));
    assert!(!is_valid_env_name(""));
    assert!(!is_valid_env_name("1ABC"));
    assert!(!is_valid_env_name("FOO=BAR"));
    assert!(!is_valid_env_name("FOO BAR"));
    assert!(!is_valid_env_name("FOO-BAR"));
}

#[test]
fn non_interactive_command_args_skip_shell_integration() {
    let args = vec!["-c".into(), "echo hi".into()];
    let (cmd, plan) = build_command_with_options(PathBuf::from("/bin/bash"), &args, true, true);
    assert!(plan.is_none());
    let argv: Vec<String> = cmd
        .get_argv()
        .iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    assert_eq!(argv, vec!["/bin/bash", "-c", "echo hi"]);
}

#[test]
fn bash_rc_override_skips_bash_rcfile_injection() {
    let args = vec!["--norc".into()];
    let (cmd, plan) = build_command_with_options(PathBuf::from("/bin/bash"), &args, false, true);
    assert!(plan.is_none());
    let argv: Vec<String> = cmd
        .get_argv()
        .iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    assert_eq!(argv, vec!["/bin/bash", "-i", "--norc"]);
}

#[test]
fn bash_non_login_shell_skips_profile_and_injects_user_env() {
    let Some(bash) = find_shell(&["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"]) else {
        return;
    };
    let home = TempDir::new("bash-non-login");
    fs::write(
        home.path().join(".bash_profile"),
        "export LOGIN_PROFILE_RAN=yes\n",
    )
    .unwrap();
    fs::write(home.path().join(".bashrc"), "export BASHRC_RAN=yes\n").unwrap();

    let (tx, _rx) = broadcast::channel(64);
    let user_env = vec![
        ("HOME".into(), home.path().to_string_lossy().into_owned()),
        ("TERMLEVEL_TEST_CUSTOM".into(), "cfg_value".into()),
        ("BAD=NAME".into(), "ignored".into()),
    ];
    let (cmd, plan) = build_command_with_options(bash, &[], false, true);
    let session = Session::start_with_env(
        "si-bash-non-login".into(),
        home.path().to_string_lossy().into_owned(),
        cmd,
        &user_env,
        plan.as_ref(),
        (None, None),
        200,
        None,
        Arc::new(NotificationStore::default()),
        Arc::new(ClipboardRouter::default()),
        tx,
    )
    .expect("start non-login bash session");

    assert!(
        wait_until(Duration::from_secs(5), || session.info().at_prompt),
        "non-login bash never reached OSC 133 prompt: {:?}",
        session.info()
    );

    let marker_file = home.path().join("bash-non-login.txt");
    let script = format!(
        "printf 'login=%s|rc=%s|custom=%s\\n' \"${{LOGIN_PROFILE_RAN:-no}}\" \"${{BASHRC_RAN:-no}}\" \"${{TERMLEVEL_TEST_CUSTOM:-}}\" > '{}'\n",
        marker_file.display()
    );
    session.input(script.as_bytes());

    assert!(
        wait_until(Duration::from_secs(5), || marker_file.exists()),
        "marker file not written by non-login bash"
    );
    let marker = fs::read_to_string(&marker_file).expect("read marker");
    assert_eq!(marker.trim(), "login=no|rc=yes|custom=cfg_value");
    session.close();
}
