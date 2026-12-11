//! Remote P2P listener and pairing/allowlist helpers exposed via `termleveld service`.

mod forward;
pub mod server;
pub mod store;

use serde::Serialize;
use termlevel_protocol::iroh::{
    DEFAULT_PAIR_TTL_SECS, IrohTicket, normalize_direct_addrs, normalize_relay_url,
};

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

#[derive(Clone, Debug, Serialize)]
pub struct PairOutput {
    pub ticket: String,
    pub host_id: String,
    pub relay_url: Option<String>,
    pub direct_addrs: Vec<String>,
    pub expires_at: u64,
    pub ttl_secs: u64,
}

pub fn remote_summary() -> Result<(String, usize), String> {
    let key = store::load_or_create_secret_key()?;
    let peers = store::list_peers()?;
    Ok((key.public().to_string(), peers.len()))
}

pub fn mint_pairing_ticket(
    ttl_secs: Option<u64>,
    relay_url: Option<String>,
    label: Option<String>,
    explicit_addrs: Vec<String>,
    include_live_addrs: bool,
) -> Result<PairOutput, String> {
    let cfg = store::load_config();
    let effective_relay = relay_url.or(cfg.relay_url);
    let key = store::load_or_create_secret_key()?;
    let host_id = key.public().to_string();
    let mut raw_addrs = explicit_addrs;
    if include_live_addrs {
        raw_addrs.extend(store::load_live_direct_addrs(&host_id));
    }
    let direct_addrs = normalize_direct_addrs(&raw_addrs)?;
    let rec = store::create_pair_token(ttl_secs, label.clone())?;
    let ticket_label = label.or_else(current_hostname);
    let ticket = IrohTicket {
        id: host_id.clone(),
        relay: effective_relay.clone(),
        addrs: direct_addrs.clone(),
        token: Some(rec.token),
        label: ticket_label,
    }
    .encode()?;
    let effective_ttl = ttl_secs.unwrap_or(DEFAULT_PAIR_TTL_SECS);
    Ok(PairOutput {
        ticket,
        host_id,
        relay_url: effective_relay,
        direct_addrs,
        expires_at: rec.expires_at,
        ttl_secs: effective_ttl,
    })
}

pub fn cmd_id(args: &[String]) -> Result<(), String> {
    if !args.is_empty() {
        return Err(format!("unexpected argument '{}'", args[0]));
    }
    let key = store::load_or_create_secret_key()?;
    println!("{}", key.public());
    Ok(())
}

pub fn cmd_pair(args: &[String]) -> Result<(), String> {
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
    let out = mint_pairing_ticket(ttl_secs, relay_url, label, explicit_addrs, include_addrs)?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
    } else {
        println!("{}", out.ticket);
        if out.direct_addrs.is_empty() {
            eprintln!(
                "Single-use pairing ticket (expires in {}s). Paste into Termlevel → Settings → Hosts → Add host.",
                out.ttl_secs
            );
        } else {
            eprintln!(
                "Single-use pairing ticket with {} direct address hint(s) (expires in {}s). Paste into Termlevel → Settings → Hosts → Add host.",
                out.direct_addrs.len(),
                out.ttl_secs
            );
        }
    }
    Ok(())
}

pub fn cmd_allow(args: &[String]) -> Result<(), String> {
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
    let peer_id = peer_id.ok_or("allow requires a <client-id>")?;
    let peer = store::allow_peer(&peer_id, label)?;
    println!("Authorized client {}", peer.id);
    Ok(())
}

pub fn cmd_revoke(args: &[String]) -> Result<(), String> {
    let peer_id = args.first().ok_or("revoke requires a <client-id>")?;
    if args.len() > 1 {
        return Err(format!("unexpected argument '{}'", args[1]));
    }
    if store::revoke_peer(peer_id)? {
        println!("Revoked client {peer_id}");
    } else {
        println!("Client {peer_id} was not in the allowlist.");
    }
    Ok(())
}

pub fn cmd_peers(args: &[String]) -> Result<(), String> {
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
        println!("No authorized clients.");
        return Ok(());
    }
    for peer in peers {
        println!("{}\t{}", peer.id, peer.label.as_deref().unwrap_or("-"));
    }
    Ok(())
}
