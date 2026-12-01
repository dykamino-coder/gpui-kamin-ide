//! Shared schema-1 frame recording for benchmarks and embedded hosts.

use crate::{Document, FrameCounters};
use gpui::{App, Window};
use serde_json::{Value, json};
use std::{path::Path, string::String};

/// An explicitly enabled reader. No report, heap walk or clock read exists
/// in a host that has not created one.
pub struct Report {
    frames: Vec<Value>,
    owners: super::memory::Owners,
    memory_samples: Vec<Value>,
    idle_samples: Vec<Value>,
    status: Value,
    _reader: super::Subscription,
}

/// Journal and counter checkpoint before one frame/sample.
pub struct Watch {
    frames: FrameCounters,
    path: [u64; crate::paint_path::NAMES.len()],
    blocks: Vec<(&'static str, u64)>,
    layout: gpui::LayoutWork,
    between: Value,
}

/// The layout work of the frame (`gpui::LayoutWork`): nodes made, claimed
/// with their caches, measured, the Taffy cache's answers, nested engines,
/// and inclusive times while a report reads them.
pub(super) fn layout_engine(w: &gpui::LayoutWork) -> Value {
    let ms = |ns: u64| ns as f64 / 1e6;
    json!({
        "nodes_created": w.nodes_created, "nodes_recycled": w.nodes_recycled,
        "nodes_claimed": w.nodes_claimed, "nodes_claimed_whole": w.nodes_claimed_whole,
        "measures_performed": w.measures_performed, "measures_probed": w.measures_probed,
        "cache_leaf_hits": w.cache.leaf_hits, "cache_leaf_misses": w.cache.leaf_misses,
        "cache_parent_hits": w.cache.parent_hits, "cache_parent_misses": w.cache.parent_misses,
        "layouts": w.layouts, "nested_layouts": w.nested_layouts,
        "nested_in_layout": w.nested_in_layout,
        "layout_ms": ms(w.layout_ns), "measure_ms": ms(w.measure_ns),
        "nested_ms": ms(w.nested_ns), "nested_in_layout_ms": ms(w.nested_in_layout_ns),
        "nodes_created_in_layout": w.nodes_created_in_layout,
        "nodes_created_nested": w.nodes_created_nested,
        "measured_unkeyed": w.measured_unkeyed, "measured_keys_off": w.measured_keys_off,
        "keyed_unclaimed": w.keyed_unclaimed, "nodes_retired": w.nodes_retired,
        "stale_drops": w.stale_drops, "captures_refused": w.captures_refused,
        "whole_claims_refused": w.whole_claims_refused,
    })
}

/// The block reuse counters that moved from `before` to `after`.
fn blocks(before: &[(&'static str, u64)], after: &[(&'static str, u64)]) -> Value {
    let moved = before.iter().zip(after).filter(|(b, a)| a.1 != b.1);
    Value::Object(
        moved
            .map(|(b, a)| (a.0.into(), json!(a.1.wrapping_sub(b.1))))
            .collect(),
    )
}

impl Drop for Report {
    fn drop(&mut self) {
        gpui::time_layout_work(false);
    }
}

impl Default for Report {
    fn default() -> Self {
        Self::new()
    }
}

impl Report {
    pub fn new() -> Self {
        // The layout engines read the clock for `layout_work` while a report lives.
        gpui::time_layout_work(true);
        Self {
            frames: Vec::new(),
            owners: super::memory::Owners::default(),
            memory_samples: Vec::new(),
            idle_samples: Vec::new(),
            status: Value::Null,
            _reader: super::subscribe(),
        }
    }

    /// Start before the action that can build or replace the document tree.
    pub fn watch(&self, doc: &Document) -> Watch {
        let mut between = super::to_json(&super::take());
        between["document_roots"] = doc.take_root_phases();
        Watch {
            frames: doc.frame_counters(),
            path: crate::paint_path::read(),
            blocks: doc.block_counts(),
            layout: gpui::layout_work(),
            between,
        }
    }

    /// An explicit owner snapshot, outside frame recording. Frames reference
    /// its id; they never present an old snapshot as current memory usage.
    pub fn sample_memory(
        &mut self,
        reason: &str,
        doc: &Document,
        window: &Window,
        cx: &App,
        process_private_bytes: Option<u64>,
    ) {
        let start = std::time::Instant::now();
        let before = self.owners.walks;
        let mut memory = super::memory::owners(doc, window, cx, &mut self.owners);
        super::memory::process(&mut memory, process_private_bytes);
        memory["owner_walks"] = json!(self.owners.walks - before);
        memory["owner_walks_total"] = json!(self.owners.walks);
        memory["sample_id"] = json!(self.memory_samples.len() + 1);
        memory["reason"] = json!(reason);
        memory["after_frame"] = json!(self.frames.len());
        memory["duration_ms"] = json!(start.elapsed().as_secs_f64() * 1000.);
        self.memory_samples.push(memory);
    }

    /// A sample's additional fields (`mode`, `step`, `phases_ms`, `raster`,
    /// `error`, etc.) use the same protocol for every reader. `cold` counts
    /// the current document from zero, including work before the checkpoint.
    pub fn record(
        &mut self,
        watch: Watch,
        doc: &Document,
        cold: bool,
        fields: Value,
    ) -> Result<usize, &'static str> {
        let recording = std::time::Instant::now();
        let counts = if cold {
            let (built, replayed) = doc.retained_frames();
            (built, replayed, doc.builds_inside_draw())
        } else {
            doc.frame_counters()
                .since(&watch.frames)
                .ok_or("document frame counter regressed")?
        };
        let memory = json!({
            "sample_id": self.memory_samples.last().map(|m| &m["sample_id"]),
            "sampled": false,
            "owner_walks_total": self.owners.walks,
            "process_private_bytes": fields["memory"]["process_private_bytes"],
        });
        let mut entry = super::to_json(&super::take());
        entry["document_roots"] = doc.take_root_phases();
        // What the input before the frame and the frame itself did again.
        entry["rebuilds"] = super::rebuilds::to_json(&kamin_style::journal::take_rebuilds());
        if kamin_style::journal::geometry_requested() {
            entry["geometry"] =
                super::rebuilds::geometry_json(&kamin_style::journal::take_geometry());
        }
        let after = crate::paint_path::read();
        let path: serde_json::Map<String, Value> = crate::paint_path::NAMES
            .iter()
            .enumerate()
            .filter(|&(i, name)| *name != "write_ns" && after[i] != watch.path[i])
            .map(|(i, name)| ((*name).into(), json!(after[i].wrapping_sub(watch.path[i]))))
            .collect();
        // Paint groups the elements built since the last sample, by reason.
        let group_reasons: serde_json::Map<String, Value> = crate::group_reasons::REASONS
            .iter()
            .zip(crate::group_reasons::take())
            .filter(|&(_, n)| n != 0)
            .map(|(name, n)| ((*name).into(), json!(n)))
            .collect();
        for (key, value) in fields.as_object().into_iter().flatten() {
            entry[key] = value.clone();
        }
        let common = json!({
            "frame": self.frames.len() + 1,
            "built": counts.0, "replayed": counts.1,
            "builds_inside_draw": counts.2,
            "verdict": if counts.0 > 0 { "built" } else if counts.1 > 0 { "replayed" } else { "none" },
            "paint_path": path, "group_reasons": group_reasons, "memory": memory, "between": watch.between,
            "blocks": blocks(&watch.blocks, &doc.block_counts()),
            "layout_engine": layout_engine(&gpui::layout_work().since(&watch.layout)),
            // Totals since the thread started, by the host's request site.
            "unkeyed_measure_sites": gpui::unkeyed_measure_sites(),
        });
        for (key, value) in common.as_object().into_iter().flatten() {
            entry[key] = value.clone();
        }
        entry["phases_ms"]["journal_memory"] = json!(0.);
        entry["phases_ms"]["journal_record"] = json!(recording.elapsed().as_secs_f64() * 1000.);
        self.frames.push(entry);
        Ok(self.frames.len() - 1)
    }

    /// Enrich a drawn frame when its platform presentation is observed.
    #[cfg(feature = "why-profiler")]
    pub(super) fn annotate(&mut self, index: usize, fields: Value) {
        for (key, value) in fields.as_object().into_iter().flatten() {
            if key == "phases_ms" {
                for (name, time) in value.as_object().into_iter().flatten() {
                    self.frames[index][key][name] = time.clone();
                }
            } else {
                self.frames[index][key] = value.clone();
            }
        }
    }

    #[cfg(feature = "why-profiler")]
    pub(super) fn frames(&self) -> &[Value] {
        &self.frames
    }

    #[cfg(feature = "why-profiler")]
    pub(super) fn status(&mut self, status: Value) {
        self.status = status;
    }

    #[cfg(feature = "why-profiler")]
    pub(super) fn idle_sample(&mut self, sample: Value) {
        self.idle_samples.push(sample);
    }

    /// The same top-level document consumed by DevTools and engine-compare.
    pub fn to_json(&self) -> Value {
        let mut out = json!({"schema": super::SCHEMA, "frames": self.frames,
            "memory_samples": self.memory_samples, "owner_walks": self.owners.walks});
        if !self.status.is_null() {
            out["observations"] = self.status.clone();
        }
        if !self.idle_samples.is_empty() {
            out["idle_samples"] = json!(self.idle_samples);
        }
        out
    }

    /// Write both machine and human forms; callers choose when to do I/O,
    /// outside a measured frame.
    pub fn write(&self, dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
        std::fs::create_dir_all(dir)?;
        let out = self.to_json();
        std::fs::write(dir.join("why.json"), serde_json::to_vec_pretty(&out)?)?;
        std::fs::write(dir.join("why.txt"), super::text::render(&out))?;
        Ok(())
    }
}

/// Raster protocol fields shared by captured benchmark and viewer frames.
pub fn raster(report: gpui::frame_capture::RasterReport) -> Value {
    json!({
        "plan": report.plan, "full_by": report.full_by, "shift_miss": report.shift_miss,
        "shift_compare": report.shift_compare, "delta": report.delta, "moved_px": report.moved_px,
        "rects_count": report.rects.len(), "raster_px": report.raster_px, "rects": report.rects,
        "gpu_wait_ms": report.gpu_wait.as_secs_f64() * 1e3,
    })
}

#[cfg(test)]
mod tests;
