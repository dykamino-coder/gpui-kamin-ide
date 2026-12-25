//! Presented frames of this window, read from the engine's foreground journal.
//! Draining the journal never requests a frame.

use super::record::sample::{Input, Row, Sample};
use gpui::{
    App, Window, WindowId,
    profiler::{
        Instant, TraceGuard,
        journal::{
            ForegroundEvent, ForegroundJournalCollector, ForegroundJournalEntry as Entry,
            IntervalBoundary,
        },
    },
};

pub struct Frames {
    collector: ForegroundJournalCollector,
    window: WindowId,
    last_present: Option<Instant>,
    _trace: TraceGuard,
    /// The engine journal records while the panel shows (rebuild ledger).
    why: Option<kamin_html::why::Subscription>,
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
            .cause
            .map_or(String::new(), |((work, source, reason), n)| {
                format!("   cause {} {source} {reason} ({n})", work.name())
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
                            draw_start: draw.draw_start,
                            draw_end: draw.draw_end,
                            dirty_at: draw.dirty_at,
                            present_start: present.present_start,
                            end: present.present_end,
                        });
                    }
                    if let Some(last) = self.last_present {
                        sample
                            .interval
                            .add(present.present_end.duration_since(last));
                    }
                    self.last_present = Some(present.present_end);
                }
                Entry::Event(ForegroundEvent::Input(input)) if rows => sample.inputs.push(Input {
                    start: input.start,
                    end: input.end,
                    invalidated: input.caused_invalidation,
                }),
                Entry::Event(ForegroundEvent::Present(p)) if rows && p.window_id == self.window => {
                    sample.unpaired.push((p.present_start, p.present_end));
                }
                Entry::Event(ForegroundEvent::InputFrame {
                    window_id,
                    input_start,
                    draw_start,
                }) if rows && window_id == self.window => {
                    sample.frame_inputs.push((input_start, draw_start))
                }
                Entry::Boundary(IntervalBoundary::FrameSkipped(skip))
                    if skip.window_id == self.window =>
                {
                    sample.skipped += 1
                }
                // A pause between bursts is not a frame interval.
                Entry::Boundary(IntervalBoundary::Idle { .. }) => self.last_present = None,
                _ => {}
            }
        }
        sample
    }
}
