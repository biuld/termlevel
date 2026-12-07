//! `termleveld iroh` subcommands and daemon P2P listener integration.

pub mod server;
pub mod store;

use serde::Serialize;
use termlevel_protocol::iroh::{
    DEFAULT_PAIR_TTL_SECS, IrohTicket, normalize_direct_addrs, normalize_relay_url,
};

pub fn usage() -> &'static str {
    "\
Usage: termleveld iroh <subcommand> [options]

Subcommands:
  id
      Print this daemon's persistent Iroh Endpoint ID.
  status [--json]
      Show Iroh P2P configuration, Endpoint ID, relay URL, and authorized peer count.
  enable [--relay-url <url>]
      Enable Iroh P2P listener automatically when `termleveld daemon` starts.
  disable
      Disable automatic Iroh P2P listener startup.
  pair [--ttl <seconds>] [--relay-url <url>] [--label <name>] [--addr <ip:port>] [--no-addrs] [--json]
      Generate a short-lived, single-use pairing ticket for a Termlevel client.
      Automatically embeds the running daemon's direct UDP addresses unless --no-addrs is set.
  allow <peer-endpoint-id> [--label <name>]
      Authorize a client Endpoint ID without using a pairing ticket.
  revoke <peer-endpoint-id>
      Revoke an authorized client Endpoint ID.
  peers [--json]
      List all authorized client Endpoint IDs.
"
}

fn current_hostname() -> Option<String> {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
    if rc != 0 {
        return None;
    }
    let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = std::str::from_utf8(&buf[..len]).ok()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

pub fn cmd_iroh(args: &[String]) -> Result<(), String> {
    let Some((sub, rest)) = args.split_first() else {
        print!("{}", usage());
        return Ok(());
    };
    match sub.as_str() {
        "-h" | "--help" | "help" => {
            print!("{}", usage());
            Ok(())
        }
        "id" => cmd_id(rest),
        "status" => cmd_status(rest),
        "enable" => cmd_enable(rest),
        "disable" => cmd_disable(rest),
        "pair" => cmd_pair(rest),
        "allow" => cmd_allow(rest),
        "revoke" => cmd_revoke(rest),
        "peers" => cmd_peers(rest),
        other => Err(format!("unknown iroh subcommand '{other}'\n\n{}", usage())),
    }
}

fn cmd_id(args: &[String]) -> Result<(), String> {
    if !args.is_empty() {
        return Err(format!("unexpected argument '{}'", args[0]));
    }
    let key = store::load_or_create_secret_key()?;
    println!("{}", key.public());
    Ok(())
}

#[derive(Serialize)]
struct IrohStatusOutput {
    enabled: bool,
    endpoint_id: String,
    relay_url: Option<String>,
    authorized_peers: usize,
    state_dir: String,
}

fn cmd_status(args: &[String]) -> Result<(), String> {
    let mut json = false;
    for arg in args {
        match arg.as_str() {
            "--json" => json = true,
            other => return Err(format!("unknown option '{other}'")),
        }
    }
    let cfg = store::load_config();
    let key = store::load_or_create_secret_key()?;
    let peers = store::list_peers()?;
    let out = IrohStatusOutput {
        enabled: cfg.enabled,
        endpoint_id: key.public().to_string(),
        relay_url: cfg.relay_url,
        authorized_peers: peers.len(),
        state_dir: store::state_dir().to_string_lossy().into_owned(),
    };
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
    } else {
        println!("enabled={}", out.enabled);
        println!("endpoint_id={}", out.endpoint_id);
        println!(
            "relay_url={}",
            out.relay_url.as_deref().unwrap_or("default (n0)")
        );
        println!("authorized_peers={}", out.authorized_peers);
        println!("state_dir={}", out.state_dir);
    }
    Ok(())
}

fn cmd_enable(args: &[String]) -> Result<(), String> {
    let mut relay_url: Option<Option<String>> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--relay-url" => {
                i += 1;
                let value = args.get(i).ok_or("--relay-url requires a URL")?;
                relay_url = Some(Some(normalize_relay_url(value)?));
            }
            "--default-relay" => {
                relay_url = Some(None);
            }
            other => return Err(format!("unknown option '{other}'")),
        }
        i += 1;
    }
    let key = store::load_or_create_secret_key()?;
    let cfg = store::save_config(true, relay_url)?;
    println!("Iroh P2P enabled.");
    println!("Endpoint ID: {}", key.public());
    if let Some(relay) = cfg.relay_url {
        println!("Relay URL:   {relay}");
    } else {
        println!("Relay URL:   default (n0)");
    }
    println!(
        "Start or restart the daemon (`termleveld daemon --iroh`) for changes to take effect."
    );
    Ok(())
}

fn cmd_disable(args: &[String]) -> Result<(), String> {
    if !args.is_empty() {
        return Err(format!("unexpected argument '{}'", args[0]));
    }
    let _ = store::save_config(false, None)?;
    println!("Iroh P2P disabled for future daemon starts.");
    Ok(())
}

#[derive(Serialize)]
struct PairOutput {
    ticket: String,
    endpoint_id: String,
    relay_url: Option<String>,
    direct_addrs: Vec<String>,
    expires_at: u64,
    ttl_secs: u64,
}

fn cmd_pair(args: &[String]) -> Result<(), String> {
    let mut ttl_secs: Option<u64> = None;
    let mut relay_url: Option<String> = None;
    let mut label: Option<String> = None;
    let mut explicit_addrs: Vec<String> = Vec::new();
    let mut include_addrs = true;
    let mut json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ttl" => {
                i += 1;
                let value = args.get(i).ok_or("--ttl requires seconds")?;
                let parsed = value
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --ttl '{value}'"))?;
                ttl_secs = Some(parsed);
            }
            "--relay-url" => {
                i += 1;
                let value = args.get(i).ok_or("--relay-url requires a URL")?;
                relay_url = Some(normalize_relay_url(value)?);
            }
            "--label" => {
                i += 1;
                label = Some(args.get(i).ok_or("--label requires a value")?.clone());
            }
            "--addr" => {
                i += 1;
                let value = args.get(i).ok_or("--addr requires ip:port")?;
                explicit_addrs.push(value.clone());
            }
            "--no-addrs" => include_addrs = false,
            "--json" => json = true,
            other => return Err(format!("unknown option '{other}'")),
        }
        i += 1;
    }
    let cfg = store::load_config();
    let effective_relay = relay_url.or(cfg.relay_url);
    let key = store::load_or_create_secret_key()?;
    let endpoint_id = key.public().to_string();
    let mut raw_addrs = explicit_addrs;
    if include_addrs {
        raw_addrs.extend(store::load_live_direct_addrs(&endpoint_id));
    }
    let direct_addrs = normalize_direct_addrs(&raw_addrs)?;
    let rec = store::create_pair_token(ttl_secs, label.clone())?;
    let ticket_label = label.or_else(current_hostname);
    let ticket = IrohTicket {
        id: endpoint_id.clone(),
        relay: effective_relay.clone(),
        addrs: direct_addrs.clone(),
        token: Some(rec.token),
        label: ticket_label,
    }
    .encode()?;
    let effective_ttl = ttl_secs.unwrap_or(DEFAULT_PAIR_TTL_SECS);
    if json {
        let out = PairOutput {
            ticket,
            endpoint_id,
            relay_url: effective_relay,
            direct_addrs,
            expires_at: rec.expires_at,
            ttl_secs: effective_ttl,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
    } else {
        println!("{ticket}");
        if direct_addrs.is_empty() {
            eprintln!(
                "Single-use pairing ticket (expires in {effective_ttl}s). Paste into Termlevel → Settings → Hosts → Add host → Iroh (P2P)."
            );
        } else {
            eprintln!(
                "Single-use pairing ticket with {} direct address hint(s) (expires in {effective_ttl}s). Paste into Termlevel → Settings → Hosts → Add host → Iroh (P2P).",
                direct_addrs.len()
            );
        }
        if !cfg.enabled && direct_addrs.is_empty() {
            eprintln!(
                "Note: ensure the daemon is listening on Iroh (`termleveld iroh enable && termleveld daemon` or `termleveld daemon --iroh`)."
            );
        }
    }
    Ok(())
}

fn cmd_allow(args: &[String]) -> Result<(), String> {
    let mut peer_id: Option<String> = None;
    let mut label: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--label" => {
                i += 1;
                label = Some(args.get(i).ok_or("--label requires a value")?.clone());
            }
            other if other.starts_with('-') => return Err(format!("unknown option '{other}'")),
            other => {
                if peer_id.is_some() {
                    return Err(format!("unexpected argument '{other}'"));
                }
                peer_id = Some(other.to_owned());
            }
        }
        i += 1;
    }
    let peer_id = peer_id.ok_or("allow requires a <peer-endpoint-id>")?;
    let peer = store::allow_peer(&peer_id, label)?;
    println!("Authorized peer {}", peer.id);
    Ok(())
}

fn cmd_revoke(args: &[String]) -> Result<(), String> {
    let peer_id = args.first().ok_or("revoke requires a <peer-endpoint-id>")?;
    if args.len() > 1 {
        return Err(format!("unexpected argument '{}'", args[1]));
    }
    if store::revoke_peer(peer_id)? {
        println!("Revoked peer {peer_id}");
    } else {
        println!("Peer {peer_id} was not in the allowlist.");
    }
    Ok(())
}

fn cmd_peers(args: &[String]) -> Result<(), String> {
    let mut json = false;
    for arg in args {
        match arg.as_str() {
            "--json" => json = true,
            other => return Err(format!("unknown option '{other}'")),
        }
    }
    let peers = store::list_peers()?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&peers).map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    if peers.is_empty() {
        println!("No authorized Iroh peers.");
        return Ok(());
    }
    for peer in peers {
        println!("{}\t{}", peer.id, peer.label.as_deref().unwrap_or("-"));
    }
    Ok(())
}
