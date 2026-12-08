//! `termleveld service` CLI for installing, managing, and pairing the OS background service
//! (`systemd` on Linux, `launchd` LaunchAgent on macOS).

pub mod launchd;
mod options;
mod platform;
pub mod systemd;

pub use options::{ServiceOptions, ServiceStatus};

use crate::{client, daemon, iroh};
use options::{parse_install_or_print_args, parse_simple_args};
use serde::Serialize;
use std::{env, thread, time::Duration};
use termlevel_protocol::pb::Empty;

#[derive(Serialize)]
struct InstallOutput {
    manager: String,
    service_name: String,
    unit_path: String,
    started: bool,
    remote_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    relay_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pairing_ticket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
}

#[derive(Serialize)]
struct UninstallOutput {
    manager: String,
    service_name: String,
    unit_path: String,
    removed: bool,
}

fn usage() -> &'static str {
    "\
Usage: termleveld service <subcommand> [options]

Subcommands:
  install [--relay-url <url>] [--socket <path>] [--bin <path>]
          [--system [--user <name>]] [--no-remote] [--no-start] [--no-ticket] [--json]
      Register termleveld as an OS background service (systemd on Linux,
      LaunchAgent on macOS) with remote access enabled by default, start it,
      and print a single-use pairing ticket.
  uninstall [--system] [--json]
      Stop, disable, and remove the registered OS service definition.
  status [--system] [--json]
      Show service installation, running state, Host ID, and authorized clients.
  pair [--ttl <seconds>] [--relay-url <url>] [--label <name>] [--addr <ip:port>]
       [--no-addrs] [--json]
      Generate a short-lived, single-use pairing ticket for Termlevel.
  id
      Print this host's persistent 64-character Host ID.
  allow <client-id> [--label <name>]
      Authorize a Termlevel client by its Client ID.
  revoke <client-id>
      Revoke an authorized Termlevel client.
  peers [--json]
      List all authorized Termlevel clients.
  start | stop | restart [--system]
      Control the registered OS service.
  print [--relay-url <url>] [--socket <path>] [--bin <path>]
        [--system [--user <name>]] [--no-remote] [--format systemd|launchd]
      Print the generated service unit/plist without modifying the system.
"
}

fn skip_service_manager() -> bool {
    env::var("TERMLEVEL_SERVICE_NO_CTL")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "yes"))
        .unwrap_or(false)
}

fn handoff_idle_unmanaged_daemon(socket: &std::path::Path) -> Option<String> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    rt.block_on(async {
        let Ok(Some(mut cli)) = client::try_connect(socket).await else {
            return None;
        };
        let Ok(resp) = cli.daemon.get_status(Empty {}).await else {
            return None;
        };
        let sessions = resp.into_inner().session_count;
        if sessions > 0 {
            return Some(format!(
                "An existing unmanaged termleveld daemon on {} has {sessions} active session(s) and was left running. Run `termleveld shutdown && termleveld service restart` when ready to hand over to the service manager.",
                socket.display()
            ));
        }
        let _ = cli.daemon.stop(Empty {}).await;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if std::os::unix::net::UnixStream::connect(socket).is_err() {
                break;
            }
        }
        None
    })
}

fn wait_briefly_for_live_direct_addrs(host_id: &str) {
    for _ in 0..15 {
        if !iroh::store::load_live_direct_addrs(host_id).is_empty() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

pub fn cmd_service(args: &[String]) -> Result<(), String> {
    let Some((sub, rest)) = args.split_first() else {
        print!("{}", usage());
        return Ok(());
    };
    match sub.as_str() {
        "-h" | "--help" | "help" => {
            print!("{}", usage());
            Ok(())
        }
        "install" => cmd_install(rest),
        "uninstall" | "remove" => cmd_uninstall(rest),
        "status" => cmd_status(rest),
        "id" => iroh::cmd_id(rest),
        "pair" => iroh::cmd_pair(rest),
        "allow" => iroh::cmd_allow(rest),
        "revoke" => iroh::cmd_revoke(rest),
        "peers" => iroh::cmd_peers(rest),
        "start" | "stop" | "restart" => cmd_control(sub, rest),
        "print" => cmd_print(rest),
        other => Err(format!(
            "unknown service subcommand '{other}'\n\n{}",
            usage()
        )),
    }
}

fn cmd_print(args: &[String]) -> Result<(), String> {
    let (opts, _, format) = parse_install_or_print_args(args, true)?;
    let target = format.as_deref().unwrap_or(if cfg!(target_os = "macos") {
        "launchd"
    } else {
        "systemd"
    });
    let rendered = match target {
        "systemd" => systemd::render_unit(&opts),
        "launchd" => launchd::render_plist(&opts, &launchd::log_path()),
        _ => unreachable!(),
    };
    print!("{rendered}");
    Ok(())
}

fn cmd_install(args: &[String]) -> Result<(), String> {
    let (opts, json, _) = parse_install_or_print_args(args, false)?;
    let skip_ctl = skip_service_manager();

    let mut notice: Option<String> = None;
    if !skip_ctl && !opts.no_start {
        let already_active = current_service_active(opts.system, skip_ctl);
        if !already_active {
            let target_socket = opts
                .socket
                .clone()
                .unwrap_or_else(daemon::resolve_default_socket);
            notice = handoff_idle_unmanaged_daemon(&target_socket);
        }
    }

    let (manager, service_name, unit_path, platform_hint) = platform::install(&opts, skip_ctl)?;
    let started = !opts.no_start && !skip_ctl;

    let mut host_id: Option<String> = None;
    let mut pairing_ticket: Option<String> = None;
    let mut ticket_ttl: Option<u64> = None;
    let mut ticket_direct_addrs: usize = 0;

    if opts.enable_remote && !opts.system {
        if let Ok((id, _)) = iroh::remote_summary() {
            if started {
                wait_briefly_for_live_direct_addrs(&id);
            }
            host_id = Some(id);
        }
        if !opts.no_ticket
            && let Ok(pair) =
                iroh::mint_pairing_ticket(None, opts.relay_url.clone(), None, Vec::new(), true)
        {
            host_id = Some(pair.host_id);
            ticket_ttl = Some(pair.ttl_secs);
            ticket_direct_addrs = pair.direct_addrs.len();
            pairing_ticket = Some(pair.ticket);
        }
    }

    let hint = match (platform_hint, notice) {
        (Some(a), Some(b)) => Some(format!("{a}\n{b}")),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    if json {
        let out = InstallOutput {
            manager: manager.into(),
            service_name: service_name.into(),
            unit_path: unit_path.display().to_string(),
            started,
            remote_enabled: opts.enable_remote,
            relay_url: opts.relay_url.clone(),
            host_id,
            pairing_ticket,
            hint,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!(
        "Installed {manager} service ({service_name}) at {}",
        unit_path.display()
    );
    if started {
        println!("Service is enabled and running.");
    } else if opts.no_start {
        println!("Service definition written (not started due to --no-start).");
    }
    if let Some(ticket) = pairing_ticket {
        let ttl = ticket_ttl.unwrap_or(300);
        println!();
        if ticket_direct_addrs > 0 {
            println!(
                "Pairing ticket ({ticket_direct_addrs} direct address hint(s), expires in {ttl}s):"
            );
        } else {
            println!("Pairing ticket (expires in {ttl}s):");
        }
        println!("  {ticket}");
        println!("Paste into Termlevel → Settings → Hosts → Add host.");
    }
    if let Some(h) = hint {
        println!("Note: {h}");
    }
    Ok(())
}

fn cmd_uninstall(args: &[String]) -> Result<(), String> {
    let (system, json) = parse_simple_args(args, true)?;
    let skip_ctl = skip_service_manager();
    let (manager, service_name, unit_path, removed) = platform::uninstall(system, skip_ctl)?;

    if json {
        let out = UninstallOutput {
            manager: manager.into(),
            service_name: service_name.into(),
            unit_path: unit_path.display().to_string(),
            removed,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    if removed {
        println!(
            "Uninstalled {manager} service ({service_name}) and removed {}",
            unit_path.display()
        );
    } else {
        println!(
            "Service {service_name} is not installed ({}).",
            unit_path.display()
        );
    }
    Ok(())
}

fn cmd_status(args: &[String]) -> Result<(), String> {
    let (system, json) = parse_simple_args(args, true)?;
    let skip_ctl = skip_service_manager();
    let mut st = platform::status(system, skip_ctl);
    if !system && let Ok((id, count)) = iroh::remote_summary() {
        st.host_id = Some(id);
        st.authorized_peers = Some(count);
    }

    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&st).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!("Manager:   {}", st.manager);
    println!("Service:   {}", st.service_name);
    println!("Unit file: {}", st.unit_path);
    println!("Installed: {}", if st.installed { "yes" } else { "no" });
    if let Some(enabled) = st.enabled {
        println!("Enabled:   {}", if enabled { "yes" } else { "no" });
    }
    if let Some(active) = st.active {
        let suffix = st
            .detail
            .as_deref()
            .map(|d| format!(" ({d})"))
            .unwrap_or_default();
        println!("Active:    {}{suffix}", if active { "yes" } else { "no" });
    }
    if let Some(linger) = st.linger {
        println!("Linger:    {}", if linger { "yes" } else { "no" });
    }
    if let Some(id) = st.host_id {
        println!("Host ID:   {id}");
    }
    if let Some(peers) = st.authorized_peers {
        println!("Clients:   {peers} authorized");
    }
    Ok(())
}

fn cmd_control(action: &str, args: &[String]) -> Result<(), String> {
    let (system, _) = parse_simple_args(args, false)?;
    let skip_ctl = skip_service_manager();
    platform::control(system, action, skip_ctl)?;
    println!("Service action '{action}' completed.");
    Ok(())
}

fn current_service_active(system: bool, skip_ctl: bool) -> bool {
    platform::status(system, skip_ctl).active == Some(true)
}
