//! `termleveld` CLI: gRPC terminal multiplexer daemon, background service, and session management.

mod attach;
mod client;
mod daemon;
mod iroh;
mod service;

use std::{env, path::PathBuf, process::ExitCode};
use termlevel_protocol::{
    iroh::normalize_relay_url,
    pb::{Empty, EnvVar, SessionId, SessionOpenRequest},
};

fn usage() -> &'static str {
    "\
Usage: termleveld <command> [options]

Commands:
  daemon [--socket <path>] [--foreground] [--remote] [--relay-url <url>]
      Run the persistent gRPC terminal multiplexer daemon.
  service <subcommand> [options]
      Install, control, and pair the OS background service (systemd / launchd).
  ls [--json] [--socket <path>]
      List active and retained sessions in the daemon.
  new [--cwd <dir>] [--shell <path>] [--arg <arg>]... [--login|--no-login]
      [--env KEY=VALUE]... [--identity <id>] [--no-shell-integration]
      [--json] [--socket <path>] [-- <args...>]
      Open a new terminal session in the daemon.
  attach [<session-id>] [--detach-key <spec>] [--no-resize] [--socket <path>]
      Attach interactively to a running daemon session (default detach: Ctrl+] then d).
  kill <session-id> [--socket <path>]
      Close a terminal session and terminate its process group.
  status [--json] [--socket <path>]
      Show daemon status, protocol version, and session count.
  shutdown [--socket <path>]
      Terminate all sessions and stop the daemon.
"
}

fn main() -> ExitCode {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    match run(raw_args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("termleveld: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(raw_args: Vec<String>) -> Result<(), String> {
    let mut args = raw_args.into_iter();
    let Some(command) = args.next() else {
        print!("{}", usage());
        return Ok(());
    };
    let rest: Vec<String> = args.collect();
    match command.as_str() {
        "-h" | "--help" | "help" => {
            print!("{}", usage());
            Ok(())
        }
        "-V" | "--version" => {
            println!("termleveld {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        "daemon" => cmd_daemon(&rest),
        "service" => service::cmd_service(&rest),
        "ls" | "list" => cmd_ls(&rest),
        "new" | "open" => cmd_new(&rest),
        "attach" => attach::cmd_attach(&rest),
        "kill" | "close" => cmd_kill(&rest),
        "status" => cmd_status(&rest),
        "shutdown" => cmd_shutdown(&rest),
        other => Err(format!("unknown command '{other}'\n\n{}", usage())),
    }
}

fn parse_socket_and_flags(
    args: &[String],
) -> Result<(PathBuf, bool, bool, bool, Vec<String>), String> {
    let mut socket: Option<PathBuf> = None;
    let mut json = false;
    let mut foreground = false;
    let mut exit_on_stdin_eof = false;
    let mut positional = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--socket" => {
                i += 1;
                let value = args.get(i).ok_or("--socket requires a path")?;
                socket = Some(PathBuf::from(value));
            }
            "--json" => json = true,
            "--foreground" => foreground = true,
            "--exit-on-stdin-eof" => exit_on_stdin_eof = true,
            other if other.starts_with('-') => return Err(format!("unknown option '{other}'")),
            other => positional.push(other.to_owned()),
        }
        i += 1;
    }
    Ok((
        socket.unwrap_or_else(daemon::resolve_default_socket),
        json,
        foreground,
        exit_on_stdin_eof,
        positional,
    ))
}

fn build_rt() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| format!("create tokio runtime: {e}"))
}

fn cmd_daemon(args: &[String]) -> Result<(), String> {
    let mut socket: Option<PathBuf> = None;
    let mut foreground = false;
    let mut exit_on_stdin_eof = false;
    let mut enable_remote = false;
    let mut relay_url: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--socket" => {
                i += 1;
                let value = args.get(i).ok_or("--socket requires a path")?;
                socket = Some(PathBuf::from(value));
            }
            "--foreground" => foreground = true,
            "--exit-on-stdin-eof" => exit_on_stdin_eof = true,
            "--remote" => enable_remote = true,
            "--relay-url" => {
                i += 1;
                let value = args.get(i).ok_or("--relay-url requires a URL")?;
                relay_url = Some(normalize_relay_url(value)?);
            }
            other => return Err(format!("unknown argument '{other}'")),
        }
        i += 1;
    }
    let socket = socket.unwrap_or_else(daemon::resolve_default_socket);
    if foreground {
        build_rt()?.block_on(daemon::run_foreground(
            &socket,
            daemon::DaemonOptions {
                exit_on_stdin_eof,
                enable_remote,
                relay_url,
            },
        ))
    } else {
        daemon::spawn_background(&socket, enable_remote, relay_url.as_deref())
    }
}

fn cmd_ls(args: &[String]) -> Result<(), String> {
    let (socket, json, _, _, positional) = parse_socket_and_flags(args)?;
    if !positional.is_empty() {
        return Err(format!("unexpected argument '{}'", positional[0]));
    }
    let sessions = build_rt()?.block_on(async {
        let Some(mut cli) = client::try_connect(&socket).await? else {
            return Ok::<_, String>(Vec::new());
        };
        let list = cli
            .sessions
            .list(Empty {})
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner()
            .sessions;
        Ok(list)
    })?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&sessions).map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    if sessions.is_empty() {
        println!("No active sessions.");
        return Ok(());
    }
    for s in sessions {
        let cwd = s.current_cwd.as_deref().unwrap_or(&s.cwd);
        let label = s.status.as_ref().map(|st| st.label.as_str()).unwrap_or("");
        let status = if !label.is_empty() {
            format!(" [{label}]")
        } else {
            String::new()
        };
        println!(
            "{}\t{}\t{}\t{}{}",
            s.id,
            s.state,
            if s.title.is_empty() { "-" } else { &s.title },
            cwd,
            status
        );
    }
    Ok(())
}

fn cmd_new(args: &[String]) -> Result<(), String> {
    let mut socket: Option<PathBuf> = None;
    let mut cwd: Option<String> = None;
    let mut shell: Option<String> = None;
    let mut shell_args: Vec<String> = Vec::new();
    let mut login_shell: Option<bool> = None;
    let mut env_vars: Vec<EnvVar> = Vec::new();
    let mut identity: Option<String> = None;
    let mut shell_integration: Option<bool> = None;
    let mut json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--" => {
                shell_args.extend(args[i + 1..].iter().cloned());
                break;
            }
            "--socket" => {
                i += 1;
                socket = Some(PathBuf::from(
                    args.get(i).ok_or("--socket requires a path")?,
                ));
            }
            "--cwd" => {
                i += 1;
                cwd = Some(args.get(i).ok_or("--cwd requires a path")?.clone());
            }
            "--shell" => {
                i += 1;
                shell = Some(args.get(i).ok_or("--shell requires a path")?.clone());
            }
            "--arg" => {
                i += 1;
                shell_args.push(args.get(i).ok_or("--arg requires a value")?.clone());
            }
            "--login" => login_shell = Some(true),
            "--no-login" => login_shell = Some(false),
            "--env" => {
                i += 1;
                let pair = args.get(i).ok_or("--env requires KEY=VALUE")?;
                let (name, value) = pair
                    .split_once('=')
                    .ok_or("--env requires KEY=VALUE format")?;
                let name = name.trim();
                if name.is_empty() {
                    return Err("--env variable name must not be empty".into());
                }
                env_vars.push(EnvVar {
                    name: name.to_owned(),
                    value: value.to_owned(),
                });
            }
            "--identity" => {
                i += 1;
                identity = Some(args.get(i).ok_or("--identity requires a value")?.clone());
            }
            "--no-shell-integration" => shell_integration = Some(false),
            "--json" => json = true,
            other => return Err(format!("unknown argument '{other}'")),
        }
        i += 1;
    }
    let socket = socket.unwrap_or_else(daemon::resolve_default_socket);
    let cwd = cwd.unwrap_or_else(|| {
        env::current_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "~".into())
    });
    let info = build_rt()?.block_on(async {
        let mut cli = client::connect_or_spawn(&socket).await?;
        cli.sessions
            .open(SessionOpenRequest {
                cwd,
                foreground: None,
                background: None,
                shell,
                identity,
                group_id: None,
                shell_integration,
                args: shell_args,
                login_shell,
                env: env_vars,
            })
            .await
            .map(|r| r.into_inner())
            .map_err(|e| e.message().to_owned())
    })?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?
        );
    } else {
        println!("{}", info.id);
    }
    Ok(())
}

fn cmd_kill(args: &[String]) -> Result<(), String> {
    let (socket, _, _, _, positional) = parse_socket_and_flags(args)?;
    let session_id = positional
        .first()
        .ok_or("kill requires a <session-id>")?
        .clone();
    build_rt()?.block_on(async {
        let Some(mut cli) = client::try_connect(&socket).await? else {
            return Err("daemon is not running".into());
        };
        cli.sessions
            .close(SessionId { session_id })
            .await
            .map_err(|e| e.message().to_owned())?;
        Ok(())
    })
}

fn cmd_status(args: &[String]) -> Result<(), String> {
    let (socket, json, _, _, positional) = parse_socket_and_flags(args)?;
    if !positional.is_empty() {
        return Err(format!("unexpected argument '{}'", positional[0]));
    }
    let result = build_rt()?.block_on(async {
        let Some(mut cli) = client::try_connect(&socket).await? else {
            return Ok::<_, String>(None);
        };
        let status = cli
            .daemon
            .get_status(Empty {})
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        let workspace = cli
            .workspace
            .get_diagnostics(Empty {})
            .await
            .ok()
            .map(|r| r.into_inner());
        Ok(Some((status, workspace)))
    })?;
    let Some((status, workspace)) = result else {
        if json {
            println!("{{\"running\":false,\"socket\":{:?}}}", socket.display());
        } else {
            println!("Daemon not running ({}).", socket.display());
        }
        return Ok(());
    };
    if json {
        let mut payload = serde_json::to_value(&status).map_err(|e| e.to_string())?;
        if let Some(ws) = workspace
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(
                "workspace".into(),
                serde_json::to_value(ws).map_err(|e| e.to_string())?,
            );
        }
        println!(
            "{}",
            serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
        );
    } else {
        println!(
            "running pid={} version={} protocol={} sessions={} scrollback={} socket={}",
            status.daemon_pid,
            status.daemon_version,
            status.protocol_version,
            status.session_count,
            status.scrollback,
            socket.display()
        );
        if let Some(ws) = workspace {
            println!(
                "workspace clients={} git_leases={} discovery_subs={} watches={}/{} os_paths={} path_cache={} symbol_cache={}",
                ws.active_clients,
                ws.active_git_leases,
                ws.active_discovery_subs,
                ws.active_dir_watches,
                ws.active_file_watches,
                ws.os_watched_paths,
                ws.path_cache_entries,
                ws.symbol_cache_entries,
            );
        }
    }
    Ok(())
}

fn cmd_shutdown(args: &[String]) -> Result<(), String> {
    let (socket, _, _, _, positional) = parse_socket_and_flags(args)?;
    if !positional.is_empty() {
        return Err(format!("unexpected argument '{}'", positional[0]));
    }
    build_rt()?.block_on(async {
        let Some(mut cli) = client::try_connect(&socket).await? else {
            println!("Daemon is not running.");
            return Ok(());
        };
        let _ = cli.daemon.stop(Empty {}).await;
        Ok(())
    })
}
