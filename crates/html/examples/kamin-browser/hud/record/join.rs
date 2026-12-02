//! The joins written into a session, not left to a reader: each presented
//! frame with the engine draws that closed inside its window draw (a draw
//! closes in the paint of that draw, on the same thread), each action with
//! the input dispatch its handler ran in and with the frame that presented
//! its draw. Blink ties an event to the frame by its frame index and splits
//! the wait as input delay, processing and presentation; Gecko carries the
//! input's time into the composition as a payload.

use super::sample::{Input, Row, Sample};
use super::{Recorder, merge, ms};
use kamin_html::why::{RebuildDraw as Draw, RebuildWork, draw_phases_ms};
use serde_json::{Map, Value, json};
use std::time::{Duration, Instant};

/// Samples an action waits for a frame of its draw before it is written without one.
const WAIT: u8 = 3;

/// An action held until its frame is known.
pub struct Pending {
    /// When its handler ran.
    pub at: Instant,
    /// When the OS queued its event, as read in the handler.
    pub os: Option<Instant>,
    /// The engine draw its work joins (`open_draw` in the handler).
    pub draw: u64,
    pub line: Value,
    pub input: Option<Input>,
    pub waited: u8,
}

type Frame<'a> = (Row, Vec<&'a Draw>);

fn within(at: Instant, (start, end): (Instant, Instant)) -> bool {
    start <= at && at <= end
}

/// The sum of the draws' root phases, when any was observed.
fn phases(draws: &[&Draw]) -> Option<[Duration; 6]> {
    let mut sum: Option<[Duration; 6]> = None;
    for p in draws.iter().filter_map(|d| d.phases) {
        let s = sum.get_or_insert([Duration::ZERO; 6]);
        s.iter_mut().zip(p).for_each(|(s, p)| *s += p);
    }
    sum
}

impl Recorder {
    /// Preserve the final sample even when the writer's queue is full.
    pub fn last_frames(&mut self, sample: Sample, panel: &[(Instant, Instant)]) {
        self.writer.wait_for_room();
        self.frames(sample, panel);
    }

    /// Write a panel sample: its frames, the draws that did work, the
    /// actions whose frame is now known, and what the journals dropped.
    /// `panel`: spans in which the panel's own tick invalidated the window.
    pub fn frames(&mut self, s: Sample, panel: &[(Instant, Instant)]) {
        let (draws, more) = kamin_html::why::take_frame_summaries();
        let frames: Vec<Frame<'_>> = (s.rows.iter())
            .map(|r| {
                let span = (r.draw_start, r.draw_end);
                let own = draws
                    .iter()
                    .filter(|d| d.at.is_some_and(|at| within(at, span)));
                (*r, own.collect())
            })
            .collect();
        let mut inputs = std::mem::take(&mut self.inputs);
        inputs.extend(s.inputs.iter().copied());
        for (row, own) in &frames {
            self.line(self.frame_line(row, own, &inputs, panel));
        }
        for d in draws.iter().filter(|d| d.records != [0; 4]) {
            self.line(self.rebuild_line(d));
        }
        // Frame attribution must see all pending actions before answer removes
        // them; reversing this order loses invalidated_by.actions in the file.
        self.answer(&s.inputs, &frames, false);
        self.inputs = s.inputs;
        if s.skipped > 0 || s.lost > 0 || more > 0 {
            let t = self.ms(Instant::now());
            self.line(json!({"t": t, "kind": "skipped", "frames": s.skipped,
                "lost_entries": s.lost, "draws_past_bound": more}));
        }
    }

    fn frame_line(
        &self,
        row: &Row,
        own: &[&Draw],
        inputs: &[Input],
        panel: &[(Instant, Instant)],
    ) -> Value {
        let by = self.invalidated_by(row, own, inputs, panel);
        let cause = ["input", "panel", "other"]
            .into_iter()
            .find(|k| by.iter().any(|b| b["by"] == *k));
        json!({"t": self.ms(row.end), "kind": "frame",
            "draws": own.iter().map(|d| d.draw).collect::<Vec<_>>(),
            "cause": cause, "invalidated_by": by,
            "draw_start_t": self.ms(row.draw_start),
            "draw_ms": ms(row.draw_end - row.draw_start),
            "present_ms": ms(row.end - row.present_start),
            "dirty_to_present_ms": row.dirty_at.map(|at| ms(row.end - at)),
            "phases_from_t": self.phases_from_t(own),
            "phases_ms": draw_phases_ms(phases(own))})
    }

    /// Everything that invalidated the window for this frame, from its first
    /// invalidation to the start of its draw: the input dispatches that asked
    /// for a frame (and the actions joined to its draws), the panel's ticks,
    /// and `other` when the first invalidation was neither.
    fn invalidated_by(
        &self,
        row: &Row,
        own: &[&Draw],
        inputs: &[Input],
        panel: &[(Instant, Instant)],
    ) -> Vec<Value> {
        let Some(dirty) = row.dirty_at else {
            return Vec::new();
        };
        let until = (dirty, row.draw_start);
        let overlaps = |(start, end): (Instant, Instant)| start <= until.1 && end >= until.0;
        let input = (inputs.iter())
            .filter(|i| i.invalidated && overlaps((i.start, i.end)))
            .count();
        let actions = (self.pending.iter())
            .filter(|p| own.iter().any(|d| d.draw == p.draw))
            .count();
        let ticks = panel.iter().filter(|span| overlaps(**span)).count();
        let first_known = (panel.iter().any(|span| within(dirty, *span)))
            || inputs
                .iter()
                .any(|i| i.invalidated && within(dirty, (i.start, i.end)));
        let mut by = Vec::new();
        if input > 0 {
            by.push(json!({"by": "input", "inputs": input, "actions": actions}));
        }
        if ticks > 0 {
            by.push(json!({"by": "panel", "ticks": ticks}));
        }
        if !first_known {
            by.push(json!({"by": "other"}));
        }
        by
    }

    /// The earliest start of the root attempts whose phases a frame's draws
    /// report: the phases lie between it and the draws' close.
    fn phases_from_t(&self, draws: &[&Draw]) -> Option<f64> {
        let from = draws.iter().filter_map(|d| d.phases_from).min()?;
        Some(self.ms(from))
    }

    fn rebuild_line(&self, d: &Draw) -> Value {
        let group = |g: Option<((RebuildWork, &str, &str), u64)>| {
            g.map(|((work, source, reason), nodes)| {
                json!({"work": work.name(), "source": source, "reason": reason, "nodes": nodes})
            })
        };
        let nodes: Map<String, Value> = (kamin_html::why::REBUILD_WORKS.iter())
            .zip(d.nodes)
            .map(|(k, n)| ((*k).to_owned(), json!(n)))
            .collect();
        let t = d.at.map_or(0., |at| self.ms(at));
        json!({"t": t, "kind": "rebuild", "draw": d.draw, "built": d.built, "miss": d.miss,
            "nodes": nodes, "top": group(d.top), "cause": group(d.cause),
            "layout_calls": d.layout_calls, "phases_from_t": self.phases_from_t(&[d]),
            "phases_ms": draw_phases_ms(d.phases)})
    }

    /// Write the actions whose frame is known; all of them when `last`.
    pub(super) fn answer(&mut self, inputs: &[Input], frames: &[Frame<'_>], last: bool) {
        let pending = std::mem::take(&mut self.pending);
        // Actions whose work joins one draw share its phases; each keeps
        // its own dispatch (`handling_ms`).
        let draws: Vec<u64> = pending.iter().map(|p| p.draw).collect();
        for mut p in pending {
            if p.input.is_none() {
                p.input = inputs
                    .iter()
                    .find(|i| within(p.at, (i.start, i.end)))
                    .copied();
            }
            let frame = frames
                .iter()
                .find(|(_, own)| own.iter().any(|d| d.draw == p.draw));
            let missing = match (p.input, frame) {
                (Some(i), _) if !i.invalidated => Some("the input asked for no frame"),
                (_, Some(_)) => None,
                _ if last => Some("the session ended before a frame presented its draw"),
                _ if p.waited >= WAIT => Some("no presented frame of this window painted its draw"),
                _ => {
                    p.waited += 1;
                    self.pending.push(p);
                    continue;
                }
            };
            let shared = draws.iter().filter(|d| **d == p.draw).count();
            let mut line = self.action_line(p, frame.filter(|_| missing.is_none()), missing);
            if line["response"].is_object() {
                line["response"]["draw_shared_by"] = json!(shared);
            }
            self.line(line);
        }
    }

    fn action_line(&self, p: Pending, frame: Option<&Frame<'_>>, missing: Option<&str>) -> Value {
        // The OS time counts only for an action inside an input dispatch,
        // and is never after the dispatch began (its clock is coarser).
        let os = (p.os.zip(p.input)).map(|(os, i)| os.min(i.start));
        let began = os.or(p.input.map(|i| i.start)).unwrap_or(p.at);
        let mut line = json!({"t": self.ms(began), "kind": "action"});
        merge(&mut line, p.line);
        line["draw"] = json!(p.draw);
        line["input"] = p.input.map_or(Value::Null, |i| {
            json!({"os_t": os.map(|os| self.ms(os)), "start_t": self.ms(i.start),
                "end_t": self.ms(i.end), "invalidated": i.invalidated})
        });
        line["response"] = frame.map_or(Value::Null, |(row, own)| {
            let handled = p.input.map_or(p.at, |i| i.end);
            let draw = own.iter().find(|d| d.draw == p.draw);
            json!({"frame_t": self.ms(row.end),
                "input_delay_ms": (os.zip(p.input)).map(|(os, i)| ms(i.start - os)),
                "handling_ms": p.input.map(|i| ms(i.end - i.start)),
                "presentation_delay_ms": ms(row.end.saturating_duration_since(handled)),
                "total_ms": ms(row.end.saturating_duration_since(began)),
                "draw_ms": ms(row.draw_end - row.draw_start),
                "present_ms": ms(row.end - row.present_start),
                "phases_from_t": draw.and_then(|d| self.phases_from_t(&[d])),
                "phases_ms": draw_phases_ms(draw.and_then(|d| d.phases))})
        });
        line["no_response"] = json!(missing);
        line
    }
}
