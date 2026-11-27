//! Ordered PTY input. Producers never wait for the child to consume input.
use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
};

pub(super) const INPUT_LIMIT: usize = 1024 * 1024;
const PENDING_LIMIT: usize = 4 * INPUT_LIMIT;
const WRITE_BLOCK: usize = 8192;

pub(super) struct Batch {
    pub bytes: Vec<u8>,
    sequence: u64,
}

#[derive(Default)]
struct State {
    queue: VecDeque<Batch>,
    pending: usize,
    sequence: u64,
    warning: Option<(u64, &'static str)>,
    closed: bool,
}

#[derive(Default)]
pub(super) struct InputQueue {
    state: Mutex<State>,
    ready: Condvar,
}

impl InputQueue {
    pub fn push(&self, bytes: &[u8]) -> Result<(), ()> {
        let mut state = self.state.lock().unwrap();
        if state.closed || bytes.is_empty() {
            return Ok(());
        }
        state.sequence += 1;
        let sequence = state.sequence;
        let warning = if bytes.len() > INPUT_LIMIT {
            Some("Input not sent: paste exceeds 1 MiB. Use a smaller paste.")
        } else if bytes.len() > PENDING_LIMIT - state.pending {
            Some(
                "Input not sent: terminal input buffer is full. Retry when the program resumes reading.",
            )
        } else {
            None
        };
        if let Some(warning) = warning {
            state.warning = Some((sequence, warning));
            return Err(());
        }
        state.pending += bytes.len();
        let mut remaining = bytes;
        if let Some(tail) = state.queue.back_mut() {
            let count = remaining.len().min(WRITE_BLOCK - tail.bytes.len());
            if count > 0 {
                tail.bytes.extend_from_slice(&remaining[..count]);
                tail.sequence = sequence;
                remaining = &remaining[count..];
            }
        }
        for chunk in remaining.chunks(WRITE_BLOCK) {
            state.queue.push_back(Batch {
                bytes: chunk.to_vec(),
                sequence,
            });
        }
        self.ready.notify_one();
        Ok(())
    }

    pub fn next(&self) -> Option<Batch> {
        let mut state = self.state.lock().unwrap();
        loop {
            if state.closed {
                return None;
            }
            if let Some(batch) = state.queue.pop_front() {
                return Some(batch);
            }
            state = self.ready.wait(state).unwrap();
        }
    }

    pub fn delivered(&self, batch: &Batch) -> bool {
        let mut state = self.state.lock().unwrap();
        state.pending = state.pending.saturating_sub(batch.bytes.len());
        if state
            .warning
            .is_some_and(|(sequence, _)| batch.sequence > sequence)
        {
            state.warning = None;
            return true;
        }
        false
    }

    pub fn warning(&self) -> Option<String> {
        self.state
            .lock()
            .unwrap()
            .warning
            .map(|(_, text)| text.into())
    }

    pub fn close(&self) {
        let mut state = self.state.lock().unwrap();
        state.closed = true;
        state.queue.clear();
        state.pending = 0;
        state.warning = None;
        self.ready.notify_all();
    }
}
