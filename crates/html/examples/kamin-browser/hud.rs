//! On-screen profiler: frames, CPU, memory and GPU of the viewer, refreshed once a second.
//! Frame numbers come from the engine's own journal; the panel adds no meter of its own.

#[cfg(feature = "why-profiler")]
#[path = "hud/frames.rs"]
mod frames;
#[path = "hud/gpu.rs"]
mod gpu;
#[path = "hud/process.rs"]
mod process;
#[cfg(any(test, feature = "why-profiler"))]
#[cfg_attr(not(feature = "why-profiler"), allow(dead_code))]
#[path = "hud/record.rs"]
pub mod record;

use crate::{app::Browser, viewport};
use gpui::{App, Context, IntoElement, SharedString, Task, Window, div, prelude::*, px, rgb, rgba};
use std::time::{Duration, Instant};

pub struct Hud {
    pub visible: bool,
    lines: Vec<SharedString>,
    last: Option<(Instant, process::Sample)>,
    gpu: Option<gpu::Counters>,
    cores: f64,
    #[cfg(feature = "why-profiler")]
    frames: frames::Frames,
    /// The session being recorded (`record`).
    #[cfg(feature = "why-profiler")]
    pub recorder: Option<record::Recorder>,
    /// Spans in which the panel's own tick invalidated the window (recording).
    #[cfg(feature = "why-profiler")]
    panel: Vec<(Instant, Instant)>,
    /// The last word about recording (where it goes, where it was saved).
    pub note: Option<String>,
    /// F4 turned the engine journal on.
    journal: bool,
}

fn mb(bytes: u64) -> f64 {
    bytes as f64 / (1024. * 1024.)
}

impl Hud {
    pub fn new(window: &Window, cx: &App) -> Self {
        #[cfg(not(feature = "why-profiler"))]
        let _ = (window, cx);
        Self {
            visible: true,
            lines: vec!["Profiler: first sample in one second".into()],
            last: None,
            gpu: gpu::Counters::open(),
            cores: std::thread::available_parallelism().map_or(1., |n| n.get() as f64),
            #[cfg(feature = "why-profiler")]
            frames: frames::Frames::new(window, cx),
            #[cfg(feature = "why-profiler")]
            recorder: None,
            #[cfg(feature = "why-profiler")]
            panel: Vec::new(),
            note: None,
            journal: false,
        }
    }

    /// A session records.
    pub fn recording(&self) -> bool {
        #[cfg(feature = "why-profiler")]
        return self.recorder.is_some();
        #[cfg(not(feature = "why-profiler"))]
        false
    }

    /// The engine journal records while F4 turned it on or a session
    /// records; the panel's frame and CPU numbers are then those of an
    /// engine with the journal on.
    pub fn watch(&mut self) {
        #[cfg(feature = "why-profiler")]
        self.frames.watch(self.journal || self.recording());
    }

    /// F4: the engine journal on or off.
    pub fn toggle_journal(&mut self) {
        self.journal = !self.journal;
        self.watch();
    }

    pub fn toggle(&mut self) {
        self.visible = !self.visible;
        // A hidden panel turns the journal off (a recording keeps it).
        self.journal &= self.visible;
        self.watch();
        // A hidden panel takes no samples; the next one starts a fresh interval.
        self.last = None;
        self.lines = vec!["Profiler: first sample in one second".into()];
    }

    fn sample(&mut self, viewport: (f32, f32), window: &Window) {
        let now = Instant::now();
        let process = process::sample();
        let elapsed = self
            .last
            .map(|(at, _)| now.duration_since(at).as_secs_f64())
            .filter(|seconds| *seconds > 0.);
        let mut lines = Vec::new();
        #[cfg(feature = "why-profiler")]
        {
            let mut frames = self.frames.drain(self.recorder.is_some());
            if let Some(r) = self.recorder.as_mut() {
                r.frames(frames.for_record(), &std::mem::take(&mut self.panel));
            }
            let fps = elapsed.map_or(0., |seconds| f64::from(frames.presented) / seconds);
            lines.push(format!(
                "FRAMES  {fps:.0} FPS   interval avg/max {} ms",
                frames.interval.text()
            ));
            lines.push(format!(
                "        draw {} ms   present {} ms",
                frames.draw.text(),
                frames.present.text()
            ));
            lines.push(format!(
                "        dirty to present {} ms   skipped {}   lost entries {}",
                frames.dirty_to_present.text(),
                frames.skipped,
                frames.lost
            ));
            lines.push(self.frames.rebuild_line());
        }
        #[cfg(not(feature = "why-profiler"))]
        lines.push("FRAMES  built without engine journal (why-profiler)".to_owned());
        let cpu = match (process, self.last, elapsed) {
            (Some(process), Some((_, before)), Some(seconds)) => {
                Some(process.cpu_100ns.saturating_sub(before.cpu_100ns) as f64 / 1e7 / seconds)
            }
            _ => None,
        };
        lines.push(cpu.map_or("CPU     -".to_owned(), |cpu| {
            format!(
                "CPU     {:.1} % of one core   {:.1} % of machine ({:.0} logical cores)",
                cpu * 100.,
                cpu * 100. / self.cores,
                self.cores
            )
        }));
        if let Some(process) = process {
            lines.push(format!(
                "MEMORY  private {:.0} MB   working set {:.0} MB (peak {:.0})",
                mb(process.private),
                mb(process.working),
                mb(process.peak_working)
            ));
        }
        let gpu = self
            .gpu
            .as_ref()
            .map(gpu::Counters::sample)
            .unwrap_or_default();
        let value = |bytes: Option<u64>| bytes.map_or("-".to_owned(), |b| format!("{:.0}", mb(b)));
        lines.push(format!(
            "GPU     load {} %   dedicated {} MB, shared {} MB",
            gpu.load.map_or("-".to_owned(), |load| format!("{load:.0}")),
            value(gpu.dedicated),
            value(gpu.shared)
        ));
        let mut textures = 0;
        window.gpu_memory(&mut |_, bytes, _| textures += bytes);
        let device = window
            .gpu_specs()
            .map_or("unknown device".to_owned(), |specs| {
                if specs.is_software_emulated {
                    format!("{} (software rasterizer)", specs.device_name)
                } else {
                    specs.device_name
                }
            });
        lines.push(format!(
            "        engine textures {:.1} MB   {device}",
            mb(textures)
        ));
        #[cfg(feature = "why-profiler")]
        if let Some(r) = self.recorder.as_mut() {
            lines.push(r.load(serde_json::json!({"cpu_core_pct": cpu.map(|c| c * 100.),
                "private_bytes": process.map(|p| p.private), "working_bytes": process.map(|p| p.working),
                "gpu_load_pct": gpu.load, "gpu_dedicated_bytes": gpu.dedicated,
                "gpu_shared_bytes": gpu.shared, "texture_bytes": textures})));
        }
        if let (Some(note), false) = (&self.note, self.recording()) {
            lines.push(note.clone());
        }
        lines.push(format!(
            "WINDOW  page {:.0} x {:.0}   scale {:.2}",
            viewport.0,
            viewport.1,
            window.scale_factor()
        ));
        lines.push(
            "F3 - hide, F4 - engine journal, F9 - record. The panel itself draws 1 frame/s."
                .to_owned(),
        );
        self.lines = lines.into_iter().map(SharedString::from).collect();
        if let Some(process) = process {
            self.last = Some((now, process));
        }
    }

    pub fn panel(&self) -> impl IntoElement {
        let mut panel = div()
            .absolute()
            .top(px(viewport::TOOLBAR_HEIGHT + 8.))
            .right(px(24.))
            .flex()
            .flex_col()
            .px_2()
            .py_1()
            .rounded_sm()
            .bg(rgba(0x000000d8))
            .text_color(rgb(0x8dff9f))
            .text_size(px(12.))
            .font_family("Consolas")
            .whitespace_nowrap();
        for line in &self.lines {
            panel = panel.child(line.clone());
        }
        panel
    }
}

/// The host owns this task only while the panel is visible.
pub fn start(window: &mut Window, cx: &mut Context<Browser>) -> Task<()> {
    cx.spawn_in(window, async move |this, cx| {
        loop {
            cx.background_executor().timer(Duration::from_secs(1)).await;
            let alive = this.update_in(cx, |this, window, cx| {
                if !this.hud.visible && !this.hud.recording() {
                    return None;
                }
                let viewport = this.viewport;
                this.hud.sample(viewport, window);
                let notified = Instant::now();
                cx.notify();
                Some(notified)
            });
            // The notify invalidated the window as the update's effects flushed.
            let Ok(Some(_notified)) = alive else { break };
            #[cfg(feature = "why-profiler")]
            let _ = this.update(cx, |this, _| this.hud.panel_notified(_notified));
        }
    })
}
