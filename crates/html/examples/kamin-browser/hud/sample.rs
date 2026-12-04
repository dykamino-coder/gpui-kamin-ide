//! What the profiler panel reads from the engine's foreground journal once a
//! second: frame counts and spans, and for a recorded session each presented
//! frame and input dispatch. Plain data, built without `why-profiler`, so the
//! session recorder that joins them is tested in `cargo test --workspace`;
//! only the collector that fills them (`frames`) needs the feature.

use gpui::profiler::Instant;
use std::time::Duration;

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
    /// Each platform input dispatch, only while a session records.
    pub inputs: Vec<Input>,
    /// Exact invalidating dispatch -> window draw edges.
    pub frame_inputs: Vec<(Instant, Instant)>,
    /// Submission without available draw timing, including discarded draws.
    pub unpaired: Vec<(Instant, Instant)>,
}

/// One presented frame of a recorded session.
#[derive(Clone, Copy, Debug)]
pub struct Row {
    /// When the window draw started and ended (the engine's draws that
    /// closed between them are this frame's).
    pub draw_start: Instant,
    pub draw_end: Instant,
    /// The frame's first invalidation, when it was observed.
    pub dirty_at: Option<Instant>,
    pub present_start: Instant,
    pub end: Instant,
}

/// One platform input dispatch: when it started and ended, and whether it
/// invalidated a window (gpui's `InputTiming`).
#[derive(Clone, Copy, Debug)]
pub struct Input {
    pub start: Instant,
    pub end: Instant,
    pub invalidated: bool,
}

#[derive(Default, Clone, Copy)]
pub struct Span {
    total: Duration,
    max: Duration,
    count: u32,
}

impl Span {
    pub fn add(&mut self, duration: Duration) {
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

impl Sample {
    /// The rows and inputs a recorder writes, taken out; the counts copied.
    pub fn for_record(&mut self) -> Self {
        Self {
            rows: std::mem::take(&mut self.rows),
            inputs: std::mem::take(&mut self.inputs),
            frame_inputs: std::mem::take(&mut self.frame_inputs),
            unpaired: std::mem::take(&mut self.unpaired),
            skipped: self.skipped,
            lost: self.lost,
            ..Default::default()
        }
    }
}
