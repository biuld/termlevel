//! Interactive TUI client for `termleveld attach [<session-id>]`.
//!
//! Connects to a live session in `termleveld` over gRPC (`WatchViewport`,
//! `StreamInput`, `WatchSessions`), puts the local TTY in raw mode on the
//! alternate screen, streams raw keystrokes to the PTY, renders incremental
//! ANSI viewport updates with DEC mode 2026 synchronized output, forwards
//! `SIGWINCH` resizes, and cleanly detaches without terminating the session.

mod detach;
mod render;
mod resolve;
mod tty;

use crate::{client, daemon};
use detach::DetachFilter;
use render::AnsiRenderer;
use resolve::{AttachArgs, parse_attach_args, resolve_target_session};
use std::{
    io::{self, Write},
    path::PathBuf,
};
use termlevel_protocol::pb::{
    Empty, InputCommand, ResizeCommand, TerminalSize, ViewportCommand, ViewportSubscribe,
    input_command::Payload as InputPayload, viewport_command::Payload as ViewportPayload,
};
use tokio::sync::mpsc;
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tty::{StdinReader, TtyGuard, TtySize};

enum ExitReason {
    Detached,
    SessionExited { code: Option<u32> },
    SessionRemoved,
    SessionError(String),
    DaemonDisconnected,
    StdinEof,
}

pub fn cmd_attach(args: &[String]) -> Result<(), String> {
    let opts = parse_attach_args(args)?;
    let socket = opts
        .socket
        .clone()
        .unwrap_or_else(daemon::resolve_default_socket);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| format!("create tokio runtime: {e}"))?;
    rt.block_on(run_attach(socket, opts))
}

async fn run_attach(socket: PathBuf, opts: AttachArgs) -> Result<(), String> {
    let Some(mut cli) = client::try_connect(&socket).await? else {
        return Err("daemon is not running".into());
    };
    let listed = cli
        .sessions
        .list(Empty {})
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner()
        .sessions;
    let session = resolve_target_session(&listed, opts.target.as_deref())?;
    let session_id = session.id.clone();

    // Enter raw mode & alternate screen only after verifying the target session.
    let tty = TtyGuard::enter()?;
    let mut tty_size = tty.size();

    let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let stdin_reader = StdinReader::spawn(stdin_tx)?;

    // Watch session metadata for exit, removal, title changes, and bells.
    let mut session_events = cli
        .sessions
        .watch_sessions(Empty {})
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();

    // Open streaming input pipe.
    let (input_tx, input_rx) = mpsc::unbounded_channel::<InputCommand>();
    let mut input_client = cli.sessions.clone();
    let input_task = tokio::spawn(async move {
        let _ = input_client
            .stream_input(UnboundedReceiverStream::new(input_rx))
            .await;
    });

    // Open bidirectional viewport stream.
    let (vp_tx, vp_rx) = mpsc::unbounded_channel::<ViewportCommand>();
    vp_tx
        .send(ViewportCommand {
            payload: Some(ViewportPayload::Subscribe(ViewportSubscribe {
                session_id: session_id.clone(),
                origin: 0,
                pinned: true,
            })),
        })
        .map_err(|_| "failed to subscribe to viewport stream".to_owned())?;
    let mut vp_stream = cli
        .viewport
        .watch_viewport(UnboundedReceiverStream::new(vp_rx))
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();

    if !opts.no_resize {
        send_resize(&input_tx, &session_id, tty_size);
    }

    let mut renderer = AnsiRenderer::new();
    let mut out_buf = String::with_capacity(8192);
    if !session.title.is_empty() {
        renderer.render_title(&session.title, &mut out_buf);
        flush_stdout(&mut out_buf);
    }

    let mut filter = DetachFilter::new(opts.detach_seq.clone());
    let mut last_bells: Option<u64> = None;

    let reason = run_loop(
        &session_id,
        opts.no_resize,
        &mut tty_size,
        &mut stdin_rx,
        &input_tx,
        &vp_tx,
        &mut vp_stream,
        &mut session_events,
        &mut renderer,
        &mut out_buf,
        &mut filter,
        &mut last_bells,
    )
    .await;

    // Tear down streams, stop stdin thread, and restore TTY before printing notice.
    drop(input_tx);
    drop(vp_tx);
    drop(stdin_reader);
    let _ = tokio::time::timeout(std::time::Duration::from_millis(200), input_task).await;
    drop(tty);

    match reason {
        ExitReason::Detached => {
            eprintln!(
                "[termleveld] Detached from {session_id} (session still running; detach key: {})",
                opts.detach_seq.display_hint()
            );
            Ok(())
        }
        ExitReason::SessionExited { code } => {
            if let Some(c) = code {
                eprintln!("[termleveld] Session {session_id} exited (code {c})");
            } else {
                eprintln!("[termleveld] Session {session_id} exited");
            }
            Ok(())
        }
        ExitReason::SessionRemoved => {
            eprintln!("[termleveld] Session {session_id} closed");
            Ok(())
        }
        ExitReason::SessionError(msg) => {
            eprintln!("[termleveld] Session {session_id} failed: {msg}");
            Ok(())
        }
        ExitReason::DaemonDisconnected => Err("disconnected from termleveld daemon".into()),
        ExitReason::StdinEof => {
            eprintln!("[termleveld] Detached from {session_id} (stdin closed)");
            Ok(())
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_loop(
    session_id: &str,
    no_resize: bool,
    tty_size: &mut TtySize,
    stdin_rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    input_tx: &mpsc::UnboundedSender<InputCommand>,
    vp_tx: &mpsc::UnboundedSender<ViewportCommand>,
    vp_stream: &mut tonic::Streaming<termlevel_protocol::pb::ViewportUpdate>,
    session_events: &mut tonic::Streaming<termlevel_protocol::pb::SessionEvent>,
    renderer: &mut AnsiRenderer,
    out_buf: &mut String,
    filter: &mut DetachFilter,
    last_bells: &mut Option<u64>,
) -> ExitReason {
    #[cfg(unix)]
    let mut sigwinch =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::window_change()).ok();
    #[cfg(unix)]
    let mut sigterm =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
    #[cfg(unix)]
    let mut sighup = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup()).ok();

    loop {
        #[cfg(unix)]
        let winch_fut = async {
            match sigwinch.as_mut() {
                Some(s) => s.recv().await,
                None => std::future::pending().await,
            }
        };
        #[cfg(not(unix))]
        let winch_fut = std::future::pending::<Option<()>>();

        #[cfg(unix)]
        let term_fut = async {
            match (sigterm.as_mut(), sighup.as_mut()) {
                (Some(t), Some(h)) => {
                    tokio::select! {
                        _ = t.recv() => {},
                        _ = h.recv() => {},
                    }
                }
                (Some(t), None) => {
                    let _ = t.recv().await;
                }
                (None, Some(h)) => {
                    let _ = h.recv().await;
                }
                (None, None) => std::future::pending::<()>().await,
            }
        };
        #[cfg(not(unix))]
        let term_fut = std::future::pending::<()>();

        tokio::select! {
            maybe_bytes = stdin_rx.recv() => {
                let Some(bytes) = maybe_bytes else {
                    return ExitReason::StdinEof;
                };
                let res = filter.feed(&bytes);
                if !res.forward.is_empty() {
                    let _ = input_tx.send(InputCommand {
                        session_id: session_id.to_owned(),
                        payload: Some(InputPayload::Raw(res.forward)),
                    });
                }
                if res.detached {
                    return ExitReason::Detached;
                }
            }
            maybe_update = vp_stream.next() => {
                match maybe_update {
                    Some(Ok(update)) => {
                        let _ = vp_tx.send(ViewportCommand {
                            payload: Some(ViewportPayload::AckSeq(update.seq)),
                        });
                        if renderer.render(&update, tty_size.cols, tty_size.rows, out_buf) {
                            flush_stdout(out_buf);
                        }
                    }
                    Some(Err(_)) | None => {
                        return ExitReason::DaemonDisconnected;
                    }
                }
            }
            maybe_event = session_events.next() => {
                match maybe_event {
                    Some(Ok(ev)) if ev.session_id == session_id => {
                        if let Some(prev) = *last_bells && ev.bells > prev {
                            out_buf.push('\x07');
                        }
                        *last_bells = Some(ev.bells);

                        if let Some(info) = ev.info.as_ref() {
                            if !info.title.is_empty() {
                                renderer.render_title(&info.title, out_buf);
                            }
                            if !out_buf.is_empty() {
                                flush_stdout(out_buf);
                            }
                            match info.state.as_str() {
                                "exited" => return ExitReason::SessionExited { code: info.exit_code },
                                "closed" => return ExitReason::SessionRemoved,
                                "error" => {
                                    return ExitReason::SessionError(
                                        info.error.clone().unwrap_or_else(|| "unknown error".into()),
                                    );
                                }
                                _ => {}
                            }
                        } else if !out_buf.is_empty() {
                            flush_stdout(out_buf);
                        }
                        if ev.removed {
                            return ExitReason::SessionRemoved;
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => {
                        return ExitReason::DaemonDisconnected;
                    }
                }
            }
            Some(()) = winch_fut => {
                #[cfg(unix)]
                {
                    let next = tty::query_size(libc::STDOUT_FILENO);
                    if next != *tty_size {
                        *tty_size = next;
                        renderer.invalidate();
                        if !no_resize {
                            send_resize(input_tx, session_id, *tty_size);
                        }
                    }
                }
            }
            () = term_fut => {
                return ExitReason::Detached;
            }
        }
    }
}

fn send_resize(tx: &mpsc::UnboundedSender<InputCommand>, session_id: &str, size: TtySize) {
    let _ = tx.send(InputCommand {
        session_id: session_id.to_owned(),
        payload: Some(InputPayload::Resize(ResizeCommand {
            size: Some(TerminalSize {
                cols: u32::from(size.cols),
                rows: u32::from(size.rows),
            }),
            cell_width: 0,
            line_height: 0,
        })),
    });
}

fn flush_stdout(buf: &mut String) {
    if buf.is_empty() {
        return;
    }
    let mut out = io::stdout().lock();
    let _ = out.write_all(buf.as_bytes());
    let _ = out.flush();
    buf.clear();
}
