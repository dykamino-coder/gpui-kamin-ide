//! `--mode pointer`: pointer moves over the drawn first frame, each one
//! platform move whose listener asks the window for the element under it
//! (`gpui::Window::element_at`). Reports the time of each move's dispatch and
//! the query work the hit counters saw (`gpui::hit_counters`): no frame is
//! drawn between the moves, so the numbers are the query alone, the cost a
//! moving mouse adds to a page at rest.

use super::{args::Args, view::View};
use gpui::{AsyncApp, WindowHandle};
use serde_json::{Value, json};
use std::time::Instant;

/// Moves per run: a grid over the viewport, row by row.
const COLUMNS: usize = 16;
const ROWS: usize = 12;
/// Half a frame at 60 Hz: a slower move gets a `--why` journal entry, so the
/// moves that leave the frame's own work less than half its budget are named.
const FRAME: std::time::Duration = std::time::Duration::from_micros(8_333);

pub(super) fn run(
    cx: &mut AsyncApp,
    window: WindowHandle<View>,
    args: &Args,
) -> Result<Value, Box<dyn std::error::Error>> {
    let (w, h) = (args.viewport.0 as f32, args.viewport.1 as f32);
    let before = gpui::hit_counters::snapshot();
    let mut times = Vec::with_capacity(args.runs * COLUMNS * ROWS);
    for _ in 0..args.runs {
        for row in 0..ROWS {
            for column in 0..COLUMNS {
                let x = (column as f32 + 0.5) * w / COLUMNS as f32;
                let y = (row as f32 + 0.5) * h / ROWS as f32;
                let watch = crate::why::Watch::begin(args, cx, window)?;
                let started = Instant::now();
                gpui::AppContext::update_window(cx, window.into(), |_, window, cx| {
                    let event = gpui::MouseMoveEvent {
                        position: gpui::point(gpui::px(x), gpui::px(y)),
                        pressed_button: None,
                        modifiers: gpui::Modifiers::default(),
                    };
                    window.dispatch_event(gpui::PlatformInput::MouseMove(event), cx);
                })?;
                let took = started.elapsed();
                times.push(took.as_nanos() as u64);
                // `--why`: a move slower than a frame gets its journal entry.
                if let Some(watch) = watch.filter(|_| took > FRAME) {
                    let fields = json!({"mode": "pointer", "step": "pointer_move",
                        "pointer": [x, y], "phases_ms": {"dispatch": took.as_secs_f64() * 1e3}});
                    watch.end_input(cx, window, fields)?;
                }
            }
        }
    }
    let after = gpui::hit_counters::snapshot();
    let hitboxes = gpui::AppContext::update_window(cx, window.into(), |_, window, _| {
        window.rendered_hitbox_count()
    })?;
    times.sort_unstable();
    let queries = after.queries - before.queries;
    let per = |n: u64| {
        if queries == 0 {
            0.0
        } else {
            n as f64 / queries as f64
        }
    };
    Ok(json!({
        "moves": times.len(),
        "dispatch_ns": {
            "median": times.get(times.len() / 2).copied().unwrap_or(0),
            "p95": times.get(times.len() * 95 / 100).copied().unwrap_or(0),
            "max": times.last().copied().unwrap_or(0),
        },
        "queries": queries,
        "query_ns_mean": per(after.query_ns - before.query_ns),
        "candidates_mean": per(after.candidates - before.candidates),
        "index_builds": after.index_builds - before.index_builds,
        "index_bytes": after.index_bytes - before.index_bytes,
        "entries_written_total": after.written,
        "entries_copied_total": after.copied,
        "chunks_total": after.chunks,
        "rendered_hitboxes": hitboxes,
    }))
}
