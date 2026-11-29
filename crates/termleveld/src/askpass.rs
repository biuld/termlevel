//! Synchronous `SSH_ASKPASS` bridge for `termlevel-native`.
//!
//! When OpenSSH invokes `termleveld` via `SSH_ASKPASS` with
//! `TERMLEVEL_ASKPASS_SOCKET` and `TERMLEVEL_ASKPASS_TOKEN` set, this module
//! forwards the prompt text to the parent GUI over an ephemeral Unix domain
//! socket and prints the user's answer to stdout without spinning up a Tokio
//! runtime or touching the SSH tunnel's stdio.

use serde_json::{Value, json};
use std::{
    env,
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    time::Duration,
};

pub const ENV_SOCKET: &str = "TERMLEVEL_ASKPASS_SOCKET";
pub const ENV_TOKEN: &str = "TERMLEVEL_ASKPASS_TOKEN";
const ENV_PROMPT_HINT: &str = "SSH_ASKPASS_PROMPT";
const IO_TIMEOUT: Duration = Duration::from_secs(300);

/// Returns `Some(ok)` when invoked directly by OpenSSH via `SSH_ASKPASS`
/// (detected through `TERMLEVEL_ASKPASS_SOCKET` in the environment).
/// Returns `Ok(true)` on accepted response, `Ok(false)` on user cancel
/// (so the process exits 1 quietly without polluting OpenSSH stderr).
pub fn maybe_run_from_env(args: &[String]) -> Option<Result<bool, String>> {
    let socket = env::var(ENV_SOCKET).ok().filter(|s| !s.trim().is_empty())?;
    let token = env::var(ENV_TOKEN).unwrap_or_default();
    let prompt = args.join(" ");
    Some(exchange(&socket, &token, &prompt))
}

/// Explicit CLI entrypoint (`termleveld askpass <prompt>`) for diagnostics and tests.
pub fn run_subcommand(args: &[String]) -> Result<bool, String> {
    let socket = env::var(ENV_SOCKET)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("{ENV_SOCKET} is not set"))?;
    let token = env::var(ENV_TOKEN).unwrap_or_default();
    let prompt = args.join(" ");
    exchange(&socket, &token, &prompt)
}

fn exchange(socket_path: &str, token: &str, prompt: &str) -> Result<bool, String> {
    let mut stream =
        UnixStream::connect(socket_path).map_err(|e| format!("connect askpass socket: {e}"))?;
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let prompt_hint = env::var(ENV_PROMPT_HINT)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    let req = json!({
        "token": token,
        "prompt": prompt,
        "prompt_hint": prompt_hint,
    });
    let mut line = serde_json::to_string(&req).map_err(|e| format!("encode askpass: {e}"))?;
    line.push('\n');
    stream
        .write_all(line.as_bytes())
        .map_err(|e| format!("write askpass request: {e}"))?;
    stream
        .flush()
        .map_err(|e| format!("flush askpass request: {e}"))?;

    let mut reader = BufReader::new(stream);
    let mut raw = String::new();
    let n = reader
        .read_line(&mut raw)
        .map_err(|e| format!("read askpass response: {e}"))?;
    if n == 0 {
        return Ok(false);
    }
    let reply: Value =
        serde_json::from_str(raw.trim()).map_err(|e| format!("decode askpass response: {e}"))?;
    if !reply.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        return Ok(false);
    }
    let answer = reply
        .get("response")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{answer}").map_err(|e| format!("write stdout: {e}"))?;
    stdout.flush().map_err(|e| format!("flush stdout: {e}"))?;
    Ok(true)
}
