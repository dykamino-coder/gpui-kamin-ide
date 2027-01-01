//! `--mode hover-scroll`: mouse wheel notches (three lines each, a smooth
//! trajectory like a mouse's) at a fixed cadence (`--wheel-interval-ms`)
//! under a still pointer (`--pointer`), on the live
//! clock. The content moving under the pointer changes the hovered element,
//! and its transitions run between the steps, as a mouse resting on a page
//! whose wheel turns. Each step has an arrival time on the cadence; when the
//! main thread is busy then (a frame in progress), its dispatch is late. A
//! wheel step retargets the root's smooth trajectory at its dispatch, so every
//! frame after it samples the new trajectory: its latency runs from the
//! arrival to the completion of the first frame drawn after its dispatch.
//! Frames are observed between tasks, so one that
//! completed before a later one in the same turn is missed (`frames_missed`):
//! the latency then holds up to one frame more.
use super::*;
use crate::frames::WHEEL_STEP;
use std::{cell::RefCell, rc::Rc, time::Duration};

/// The frame budget at 60 Hz: a step dispatched or shown later waited.
const FRAME: Duration = Duration::from_micros(16_667);
/// After the last step, the run waits until no frame came for this long.
const QUIET: Duration = Duration::from_millis(300);
/// Bound of the whole run after the last step.
const TAIL_LIMIT: Duration = Duration::from_secs(5);
/// Notches of room the series keeps below the drawn offset.
const AHEAD: f32 = 8.0;

struct Wheel {
    arrival: Instant,
    late: Duration,
    dispatch: Duration,
    seq: u64,
    shown: Option<(Duration, u64)>,
}

/// The CPU phases of the frames of one interval (`view::Phases`).
fn phases_json(phases: &crate::view::Phases) -> serde_json::Value {
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    json!({"build": ms(phases.build), "request_layout": ms(phases.request_layout),
        "layout": ms(phases.layout.unwrap_or_default()), "prepaint": ms(phases.prepaint),
        "paint": ms(phases.paint), "renders": phases.renders})
}

fn cpu(phases: &crate::view::Phases) -> Duration {
    phases.build
        + phases.request_layout
        + phases.layout.unwrap_or_default()
        + phases.prepaint
        + phases.paint
}

/// Median, p95 and max of `values` in milliseconds.
fn spread(mut values: Vec<Duration>) -> serde_json::Value {
    values.sort_unstable();
    let ms = |d: Option<&Duration>| d.map(|d| d.as_secs_f64() * 1e3);
    json!({"n": values.len(), "median": ms(values.get(values.len() / 2)),
        "p95": ms(values.get(values.len() * 95 / 100)), "max": ms(values.last())})
}

/// The frames completed since the last look, and the pending steps the
/// latest of them shows.
struct Seen {
    seq: u64,
    frames: Vec<Instant>,
    missed: u64,
}

impl Seen {
    fn observe(&mut self, capture: &CaptureSession, wheels: &mut [Wheel]) {
        let Some(frame) = capture.latest().filter(|f| f.seq > self.seq) else {
            return;
        };
        self.missed += frame.seq - self.seq - 1;
        self.seq = frame.seq;
        self.frames.push(frame.completed_at);
        for wheel in wheels.iter_mut().filter(|w| w.shown.is_none()) {
            if frame.seq > wheel.seq {
                let latency = frame.completed_at.saturating_duration_since(wheel.arrival);
                wheel.shown = Some((latency, frame.seq - wheel.seq));
            }
        }
    }
}

pub(super) async fn run(
    cx: &mut AsyncApp,
    window: WindowHandle<View>,
    args: &Args,
    capture: &CaptureSession,
) -> Result<serde_json::Value> {
    let (x, y) = args.pointer.ok_or("hover-scroll needs --pointer X,Y")?;
    let quiet = crate::memory::before_phase(cx, capture, args).await?;
    let mut seen = Seen {
        seq: capture.sequence(),
        frames: Vec::new(),
        missed: 0,
    };
    let mut wheels: Vec<Wheel> = Vec::with_capacity(args.runs);
    let mut intervals = Vec::with_capacity(args.runs);
    let mut watch: Option<(crate::why::Watch, usize)> = None;
    let raster = (capture.gpu_wait_time(), capture.readback_time());
    let start = Instant::now() + args.wheel_interval;
    for index in 0..args.runs {
        let arrival = start + args.wheel_interval * index as u32;
        loop {
            seen.observe(capture, &mut wheels);
            let now = Instant::now();
            if now >= arrival {
                break;
            }
            let wait = (arrival - now).min(Duration::from_millis(1));
            cx.background_executor().timer(wait).await;
        }
        // The trajectory runs ahead of the drawn offset by a few notches: the
        // series ends before the document's end could clamp it.
        let (at, max) = window.read_with(cx, |view, _| {
            (view.doc.root_scroll_offset(), view.doc.root_scroll_max())
        })?;
        if !matches!((at, max), (Some(a), Some(m)) if m.1 - a.1 >= AHEAD * WHEEL_STEP) {
            break;
        }
        let late = arrival.elapsed();
        let fresh = Rc::new(RefCell::new(crate::view::Phases::default()));
        let (before, dispatch) = window.update(cx, |view, window, cx| {
            let before = std::mem::replace(&mut view.phases, fresh);
            let started = Instant::now();
            let wheel = gpui::ScrollEvent {
                position: gpui::point(gpui::px(x), gpui::px(y)),
                // A mouse wheel notch: discrete lines, a smooth trajectory.
                delta: gpui::ScrollDelta::Lines(gpui::point(0.0, -3.0)),
                modifiers: gpui::Modifiers::default(),
                touch_phase: gpui::TouchPhase::Moved,
                source: gpui::ScrollSource::Pointer,
            };
            window.dispatch_event(gpui::PlatformInput::Scroll(wheel), cx);
            (before, started.elapsed())
        })?;
        if index > 0 {
            intervals.push(before);
        }
        if let Some((watch, step)) = watch.take() {
            let fields = json!({"mode": "hover-scroll", "step": "wheel_interval", "wheel": step,
                "phases_ms": phases_json(&intervals[step].borrow())});
            watch.end_input(cx, window, fields)?;
        }
        wheels.push(Wheel {
            arrival,
            late,
            dispatch,
            seq: capture.sequence(),
            shown: None,
        });
        watch = crate::why::Watch::begin(args, cx, window)?.map(|w| (w, wheels.len() - 1));
    }
    // The tail: the frames of the transitions the last steps started.
    let last = Instant::now();
    let mut quiet_since = Instant::now();
    let mut count = seen.frames.len();
    while last.elapsed() < TAIL_LIMIT && quiet_since.elapsed() < QUIET {
        seen.observe(capture, &mut wheels);
        if seen.frames.len() != count {
            count = seen.frames.len();
            quiet_since = Instant::now();
        }
        cx.background_executor()
            .timer(Duration::from_millis(1))
            .await;
    }
    let tail = window.update(cx, |view, _, _| {
        std::mem::replace(&mut view.phases, Rc::new(RefCell::new(Default::default())))
    })?;
    if let Some((watch, step)) = watch.take() {
        let fields = json!({"mode": "hover-scroll", "step": "wheel_tail", "wheel": step,
            "phases_ms": phases_json(&tail.borrow())});
        watch.end_input(cx, window, fields)?;
    }
    intervals.push(tail);
    let frames = &seen.frames;
    let tail_frames = frames.iter().filter(|&&f| f > last).count();
    let tail_span = frames
        .iter()
        .rfind(|&&f| f > last)
        .map(|f| f.duration_since(last));
    // The time between frames while the wheel turned: what the eye sees.
    let gaps: Vec<Duration> = frames
        .windows(2)
        .filter(|w| w[1] <= last)
        .map(|w| w[1] - w[0])
        .collect();
    let per_frame: Vec<Duration> = intervals
        .iter()
        .map(|p| p.borrow())
        .filter(|p| p.renders > 0)
        .map(|p| cpu(&p) / p.renders as u32)
        .collect();
    let gap = |w: &Wheel| w.late > FRAME / 4;
    Ok(json!({
        "pointer": [x, y],
        "wheel_interval_ms": args.wheel_interval.as_secs_f64() * 1e3,
        "steps": wheels.len(),
        "unshown_steps": wheels.iter().filter(|w| w.shown.is_none()).count(),
        "latency_ms": spread(wheels.iter().filter_map(|w| w.shown.map(|s| s.0)).collect()),
        "latency_over_frame": wheels.iter().filter(|w| w.shown.is_some_and(|s| s.0 > FRAME)).count(),
        "dispatch_late_ms": spread(wheels.iter().map(|w| w.late).collect()),
        "steps_waited_for_a_frame": wheels.iter().filter(|w| gap(w)).count(),
        "dispatch_ms": spread(wheels.iter().map(|w| w.dispatch).collect()),
        "frames_until_shown": wheels.iter().filter_map(|w| w.shown.map(|s| s.1)).collect::<Vec<_>>(),
        "frames": frames.len(), "frames_missed": seen.missed,
        "frame_gap_ms": spread(gaps),
        "tail_frames": tail_frames,
        "tail_ms": tail_span.map(|d| d.as_secs_f64() * 1e3),
        "frame_cpu_ms": spread(per_frame),
        "intervals": intervals.iter().map(|p| phases_json(&p.borrow())).collect::<Vec<_>>(),
        "raster_gpu_wait_ms": (capture.gpu_wait_time() - raster.0).as_secs_f64() * 1e3,
        "raster_readback_ms": (capture.readback_time() - raster.1).as_secs_f64() * 1e3,
        "clock": "live", "start_quiet": quiet,
    }))
}
