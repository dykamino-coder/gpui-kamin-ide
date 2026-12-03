//! Mandatory provenance captured where an action enters the recorder.

// Reload callers retain the provenance contract when recording is compiled out.
#![cfg_attr(not(feature = "why-profiler"), allow(dead_code))]

use std::time::Instant;

#[derive(Clone, Copy)]
pub enum Source {
    FileWatcher,
    WindowGeometry,
    Navigation,
    Timer,
    GestureInertia,
    ApplicationInput,
}

impl Source {
    pub fn name(self) -> &'static str {
        match self {
            Self::FileWatcher => "file_watcher",
            Self::WindowGeometry => "window_geometry",
            Self::Navigation => "navigation",
            Self::Timer => "timer",
            Self::GestureInertia => "gesture_inertia",
            Self::ApplicationInput => "application_input",
        }
    }
}

#[derive(Clone, Copy)]
pub enum Origin {
    Dispatch(Instant),
    Autonomous(Source),
}

impl Origin {
    pub fn current(window: &gpui::Window, fallback: Source) -> Self {
        #[cfg(feature = "why-profiler")]
        if let Some(id) = window.input_dispatch_start() {
            return Self::Dispatch(id);
        }
        #[cfg(not(feature = "why-profiler"))]
        let _ = window;
        Self::Autonomous(fallback)
    }
}
