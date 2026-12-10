//! CLI argument parsing and target session resolution for `termleveld attach`.

use super::detach::DetachSequence;
use std::path::PathBuf;
use termlevel_protocol::pb::SessionInfo;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct AttachArgs {
    pub(super) socket: Option<PathBuf>,
    pub(super) target: Option<String>,
    pub(super) detach_seq: DetachSequence,
    pub(super) no_resize: bool,
}

pub(super) fn parse_attach_args(args: &[String]) -> Result<AttachArgs, String> {
    let mut socket: Option<PathBuf> = None;
    let mut target: Option<String> = None;
    let mut detach_seq = DetachSequence::default();
    let mut no_resize = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--socket" => {
                i += 1;
                socket = Some(PathBuf::from(
                    args.get(i).ok_or("--socket requires a path")?,
                ));
            }
            "--detach-key" => {
                i += 1;
                let spec = args.get(i).ok_or("--detach-key requires a key sequence")?;
                detach_seq = DetachSequence::parse(spec)?;
            }
            "--no-resize" => no_resize = true,
            flag if flag.starts_with('-') => {
                return Err(format!("unknown argument '{flag}'"));
            }
            pos => {
                if target.is_some() {
                    return Err(format!("unexpected extra argument '{pos}'"));
                }
                target = Some(pos.to_owned());
            }
        }
        i += 1;
    }
    Ok(AttachArgs {
        socket,
        target,
        detach_seq,
        no_resize,
    })
}

pub(super) fn resolve_target_session(
    sessions: &[SessionInfo],
    target: Option<&str>,
) -> Result<SessionInfo, String> {
    if let Some(raw) = target {
        let query = raw.trim();
        if query.is_empty() {
            return Err("session id must not be empty".into());
        }
        if let Some(exact) = sessions.iter().find(|s| s.id == query) {
            return ensure_running(exact);
        }
        let prefix: Vec<&SessionInfo> = sessions
            .iter()
            .filter(|s| s.id.starts_with(query))
            .collect();
        if prefix.len() == 1 {
            return ensure_running(prefix[0]);
        }
        if prefix.len() > 1 {
            return Err(format_ambiguous(query, &prefix));
        }
        let sub: Vec<&SessionInfo> = sessions.iter().filter(|s| s.id.contains(query)).collect();
        if sub.len() == 1 {
            return ensure_running(sub[0]);
        }
        if sub.len() > 1 {
            return Err(format_ambiguous(query, &sub));
        }
        return Err(format!("session not found: {query}"));
    }

    let running: Vec<&SessionInfo> = sessions.iter().filter(|s| s.state == "running").collect();
    match running.as_slice() {
        [only] => Ok((*only).clone()),
        [] => Err("no running sessions in daemon (start one with `termleveld new`)".into()),
        many => {
            let mut msg = String::from("multiple running sessions; specify <session-id>:\n");
            for s in many {
                let title = if s.title.is_empty() { "-" } else { &s.title };
                msg.push_str(&format!("  {}\t{}\t{}\n", s.id, title, s.cwd));
            }
            Err(msg.trim_end().to_owned())
        }
    }
}

fn ensure_running(session: &SessionInfo) -> Result<SessionInfo, String> {
    if session.state != "running" {
        let detail = session
            .error
            .as_deref()
            .map(|e| format!(" ({e})"))
            .unwrap_or_default();
        return Err(format!(
            "session {} is not running (state: {}){detail}",
            session.id, session.state
        ));
    }
    Ok(session.clone())
}

fn format_ambiguous(query: &str, matches: &[&SessionInfo]) -> String {
    let mut msg = format!("ambiguous session id '{query}'; matches:\n");
    for s in matches {
        msg.push_str(&format!("  {}\t{}\n", s.id, s.state));
    }
    msg.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_session(id: &str, state: &str) -> SessionInfo {
        SessionInfo {
            id: id.into(),
            state: state.into(),
            cwd: "/tmp".into(),
            ..Default::default()
        }
    }

    #[test]
    fn parses_attach_cli_arguments() {
        let args = vec![
            "--socket".into(),
            "/tmp/test.sock".into(),
            "--detach-key".into(),
            "ctrl-a,d".into(),
            "--no-resize".into(),
            "session-abc".into(),
        ];
        let parsed = parse_attach_args(&args).unwrap();
        assert_eq!(parsed.socket, Some(PathBuf::from("/tmp/test.sock")));
        assert_eq!(parsed.target.as_deref(), Some("session-abc"));
        assert!(parsed.no_resize);
        assert_eq!(
            parsed.detach_seq,
            DetachSequence::Two {
                prefix: 0x01,
                action: b'd'
            }
        );
    }

    #[test]
    fn resolves_exact_unique_prefix_suffix_and_single_default_session() {
        let list = vec![
            fake_session("session-100-a", "running"),
            fake_session("session-200-b", "running"),
            fake_session("session-300-c", "exited"),
        ];

        assert_eq!(
            resolve_target_session(&list, Some("session-100-a"))
                .unwrap()
                .id,
            "session-100-a"
        );
        assert_eq!(
            resolve_target_session(&list, Some("session-200"))
                .unwrap()
                .id,
            "session-200-b"
        );
        assert_eq!(
            resolve_target_session(&list, Some("200-b")).unwrap().id,
            "session-200-b"
        );
        assert!(resolve_target_session(&list, Some("session-")).is_err());
        assert!(resolve_target_session(&list, Some("session-300-c")).is_err());
        assert!(resolve_target_session(&list, None).is_err());

        let single = vec![
            fake_session("session-only", "running"),
            fake_session("session-dead", "exited"),
        ];
        assert_eq!(
            resolve_target_session(&single, None).unwrap().id,
            "session-only"
        );
    }
}
