/// Diagnostic counters, printed in debug builds every two seconds like the
/// native renderer's own line. They distinguish sampling, lock contention,
/// engine work and input latency so a smooth-looking FPS counter cannot hide
/// where a stall came from.
#[derive(Clone, Copy, Default, Debug)]
#[allow(dead_code)] // Read only by the debug summary and the release build has none.
pub(super) struct Stats {
    pub(super) ticks: u64,
    pub(super) revisions: u64,
    pub(super) attempted: u64,
    pub(super) held: u64,
    pub(super) cached: u64,
    pub(super) fresh: u64,
    pub(super) published: u64,
    pub(super) wheel_report: u64,
    pub(super) wheel_history: u64,
    pub(super) held_run_max: u64,
    pub(super) hold_ns_max: u64,
    pub(super) wait_ns: u64,
    pub(super) wait_max_ns: u64,
    pub(super) begin_ns: u64,
    pub(super) begin_max_ns: u64,
    pub(super) capture_ns: u64,
    pub(super) capture_max_ns: u64,
    pub(super) tick_ns: u64,
    pub(super) tick_max_ns: u64,
    pub(super) gap_max_ns: u64,
}

fn ms(total_ns: u64, count: u64) -> f64 {
    if count == 0 {
        0.0
    } else {
        total_ns as f64 / count as f64 / 1_000_000.0
    }
}
fn max_ms(ns: u64) -> f64 {
    ns as f64 / 1_000_000.0
}

impl Stats {
    pub(super) fn report(
        &mut self,
        seconds: f64,
        input: (u64, u64, u64),
        modes: &str,
        label: &str,
    ) {
        let n = self.attempted.max(1);
        let line = format!(
            "[{}] terminal surface {seconds:.0}s: ticks={} rev={} capture={} fresh={} cached={} held={} publish={} | \
             wheel report={} history={} | hold ticks max={} ms max={:.1} | \
             lock wait mean {:.2} max {:.2} ms | begin mean {:.2} max {:.2} ms | \
             capture mean {:.2} max {:.2} ms | tick mean {:.2} max {:.2} ms | gap max {:.2} ms | \
             input n={} wait max {:.2} ms total max {:.2} ms | {}",
            label,
            self.ticks,
            self.revisions,
            self.attempted,
            self.fresh,
            self.cached,
            self.held,
            self.published,
            self.wheel_report,
            self.wheel_history,
            self.held_run_max,
            max_ms(self.hold_ns_max),
            ms(self.wait_ns, n),
            max_ms(self.wait_max_ns),
            ms(self.begin_ns, n),
            max_ms(self.begin_max_ns),
            ms(self.capture_ns, n),
            max_ms(self.capture_max_ns),
            ms(self.tick_ns, self.ticks.max(1)),
            max_ms(self.tick_max_ns),
            max_ms(self.gap_max_ns),
            input.0,
            max_ms(input.1),
            max_ms(input.2),
            modes,
        );
        eprintln!("{line}");
        super::super::diag::line(&line);
        *self = Stats::default();
    }
}
