//! Presented frames of this window, read from the engine's foreground journal.
//! Draining the journal never requests a frame.

use gpui::{
    App, Window, WindowId,
    profiler::{
        Instant, TraceGuard,
        journal::{ForegroundJournalCollector, ForegroundJournalEntry as Entry, IntervalBoundary},
    },
};
use std::time::Duration;

pub struct Frames {
    collector: ForegroundJournalCollector,
    window: WindowId,
    last_present: Option<Instant>,
    _trace: TraceGuard,
    /// The engine journal records while the panel shows (rebuild ledger).
    why: Option<kamin_html::why::Subscription>,
}

#[derive(Default)]
pub struct Sample {
    pub presented: u32,
    pub skipped: u32,
    pub lost: u64,
    pub draw: Span,
    pub present: Span,
    pub interval: Span,
    pub dirty_to_present: Span,
    /// Each presented frame, only while a session records (`drain`).
    pub rows: Vec<Row>,
}

/// One presented frame of a recorded session.
pub struct Row {
    pub end: Instant,
    pub draw: Duration,
    pub present: Duration,
    pub dirty: Option<Duration>,
}

#[derive(Default, Clone, Copy)]
pub struct Span {
    total: Duration,
    max: Duration,
    count: u32,
}

impl Span {
    fn add(&mut self, duration: Duration) {
        self.total += duration;
        self.max = self.max.max(duration);
        self.count += 1;
    }

    /// Mean and maximum in milliseconds, or dashes when nothing was observed.
    pub fn text(&self) -> String {
        if self.count == 0 {
            return "- / -".into();
        }
        let ms = |d: Duration| d.as_secs_f64() * 1000.;
        format!(
            "{:.1} / {:.1}",
            ms(self.total) / f64::from(self.count),
            ms(self.max)
        )
    }
}

impl Frames {
    pub fn new(window: &Window, cx: &App) -> Self {
        Self {
            _trace: gpui::profiler::trace_scope(),
            collector: cx.foreground_journal().collector(),
            window: window.window_handle().window_id(),
            last_present: None,
            // The journal costs work in every restyle: off until asked for (F4).
            why: None,
        }
    }

    /// Turn the engine journal on or off (off costs nothing).
    pub fn watch(&mut self, on: bool) {
        if on != self.why.is_some() {
            self.why = on.then(kamin_html::why::subscribe);
        }
    }

    pub fn watching(&self) -> bool {
        self.why.is_some()
    }

    /// The last document draw that did work: nodes by kind and the main reason.
    pub fn rebuild_line(&self) -> String {
        if self.why.is_none() {
            return "REBUILD journal off (F4 turns it on; it costs work in each restyle)"
                .to_owned();
        }
        let Some(last) = kamin_html::why::last_rebuild() else {
            return "REBUILD journal on; no draw did work yet".to_owned();
        };
        let counts: Vec<String> = (kamin_html::why::REBUILD_WORKS.iter().zip(last.nodes))
            .map(|(name, n)| format!("{name} {n}"))
            .collect();
        let top = last
            .top
            .map_or(String::new(), |((work, source, reason), n)| {
                format!("   top {} {source} {reason} ({n})", work.name())
            });
        format!(
            "REBUILD draw #{} {}: {}   layout calls {}{top}",
            last.draw,
            if last.built { "built" } else { "replayed" },
            counts.join("  "),
            last.layout_calls
        )
    }

    /// The frames since the last drain; `rows`: also each presented frame.
    pub fn drain(&mut self, rows: bool) -> Sample {
        let batch = self.collector.collect_unseen();
        let mut sample = Sample {
            lost: batch.lost,
            ..Default::default()
        };
        for entry in batch.entries {
            match entry {
                Entry::Boundary(IntervalBoundary::Presented(frame))
                    if frame.frame.window_id == self.window =>
                {
                    sample.presented += 1;
                    let draw = frame.frame;
                    sample
                        .draw
                        .add(draw.draw_end.duration_since(draw.draw_start));
                    let present = frame.presentation;
                    sample
                        .present
                        .add(present.present_end.duration_since(present.present_start));
                    let dirty = frame.dirty_to_present_duration();
                    if let Some(total) = dirty {
                        sample.dirty_to_present.add(total);
                    }
                    if rows {
                        sample.rows.push(Row {
                            end: present.present_end,
                            draw: draw.draw_end.duration_since(draw.draw_start),
                            present: present.present_end.duration_since(present.present_start),
                            dirty,
                        });
                    }
                    if let Some(last) = self.last_present {
                        sample
                            .interval
                            .add(present.present_end.duration_since(last));
                    }
                    self.last_present = Some(present.present_end);
                }
                Entry::Boundary(IntervalBoundary::FrameSkipped(_)) => sample.skipped += 1,
                // A pause between bursts is not a frame interval.
                Entry::Boundary(IntervalBoundary::Idle { .. }) => self.last_present = None,
                _ => {}
            }
        }
        sample
    }
}
