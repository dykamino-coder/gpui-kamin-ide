//! One pending request at most. Windows queries never run on the input path.

use crate::web::{diag, diag_sink, diag_why};
use smol::channel;
use std::time::{Duration, Instant};

pub(super) struct Reports(channel::Sender<Instant>);

impl Reports {
    fn channel() -> (Self, channel::Receiver<Instant>) {
        let (tx, rx) = channel::bounded(1);
        (Self(tx), rx)
    }

    pub(super) fn start(cx: &gpui::App) -> Self {
        let (reports, rx) = Self::channel();
        let instrumentation = cx.instrumentation().clone();
        cx.background_executor()
            .spawn(async move {
                let mut reporter = diag_why::Reporter::default();
                while let Ok(at) = rx.recv().await {
                    check("queue", at);
                    stage("frame-counters", || diag::report(&instrumentation));
                    stage("system-sample", || {
                        diag_why::report(&mut reporter, &instrumentation)
                    });
                }
            })
            .detach();
        reports
    }

    pub(super) fn request(&self) {
        // Counters continue accumulating while the consumer is busy.
        let _ = self.0.try_send(Instant::now());
    }
}

pub(super) fn stage(name: &'static str, work: impl FnOnce()) {
    let start = Instant::now();
    work();
    check(name, start);
}

fn check(name: &str, start: Instant) {
    let elapsed = start.elapsed();
    if elapsed >= Duration::from_millis(50) {
        diag_sink::emit_line(format!(
            "[maintenance] phase={name} elapsed_ms={}",
            elapsed.as_millis()
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stalled_report_never_queues_more_than_one_follow_up() {
        let (reports, rx) = Reports::channel();
        reports.request();
        let first = rx.try_recv().unwrap();
        for _ in 0..5 {
            reports.request();
        }
        assert!(rx.try_recv().unwrap() >= first);
        assert!(rx.is_empty());
        drop(reports);
        assert!(rx.is_closed());
    }
}
