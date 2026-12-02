//! Frame bounds are preserved independently from phase totals: overlap may be partial.

use super::{
    Recorder, ms,
    sample::{Input, Row},
};
use kamin_html::why::{RebuildDraw as Draw, RebuildWork, draw_phases_ms};
use serde_json::{Map, Value, json};
use std::time::{Duration, Instant};

fn phases(draws: &[&Draw]) -> Option<[Duration; 6]> {
    let mut sum: Option<[Duration; 6]> = None;
    for p in draws.iter().filter_map(|d| d.phases) {
        let s = sum.get_or_insert([Duration::ZERO; 6]);
        s.iter_mut().zip(p).for_each(|(s, p)| *s += p);
    }
    sum
}

impl Recorder {
    pub(super) fn frame_line(
        &self,
        row: &Row,
        own: &[&Draw],
        inputs: &[Input],
        panel: &[(Instant, Instant)],
        links: &super::identity::Links,
    ) -> Value {
        let by = self.invalidated_by(row, own, inputs, panel, links);
        let cause = ["input", "panel", "other"]
            .into_iter()
            .find(|k| by.iter().any(|b| b["by"] == *k));
        let roots: Vec<_> = own
            .iter()
            .filter_map(|d| {
                Some(json!({
            "draw": d.draw, "start_t": self.ms(d.phases_from?), "end_t": self.ms(d.at?),
            "phases_ms": draw_phases_ms(d.phases)}))
            })
            .collect();
        json!({"t": self.ms(row.end), "kind": "frame",
            "draws": own.iter().map(|d| d.draw).collect::<Vec<_>>(),
            "cause": cause, "invalidated_by": by, "root_intervals": roots,
            "draw_start_t": self.ms(row.draw_start), "draw_end_t": self.ms(row.draw_end),
            "draw_start_id": self.timestamp_id(row.draw_start),
            "present_start_t": self.ms(row.present_start),
            "presentation_source": "gpui_platform_render_return",
            "presentation_status": "unconfirmed", "renderer_success": null,
            "draw_ms": ms(row.draw_end - row.draw_start),
            "present_ms": ms(row.end - row.present_start),
            "dirty_to_present_ms": row.dirty_at.map(|at| ms(row.end - at)),
            "phases_from_t": self.phases_from_t(own), "phases_ms": draw_phases_ms(phases(own))})
    }

    pub(super) fn rebuild_line(&self, d: &Draw) -> Value {
        let group = |g: Option<((RebuildWork, &str, &str), u64)>| {
            g.map(|((work, source, reason), nodes)| json!({"work": work.name(), "source": source, "reason": reason, "nodes": nodes}))
        };
        let nodes: Map<String, Value> = kamin_html::why::REBUILD_WORKS
            .iter()
            .zip(d.nodes)
            .map(|(k, n)| ((*k).to_owned(), json!(n)))
            .collect();
        json!({"t": d.at.map_or(0., |at| self.ms(at)), "kind": "rebuild", "draw": d.draw,
            "built": d.built, "miss": d.miss, "nodes": nodes, "top": group(d.top),
            "cause": group(d.cause), "layout_calls": d.layout_calls,
            "phases_from_t": self.phases_from_t(&[d]), "phases_ms": draw_phases_ms(d.phases)})
    }
}
