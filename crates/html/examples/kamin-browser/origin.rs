//! Mandatory provenance captured where an action enters the recorder.

// Reload callers retain the provenance contract when recording is compiled out.
#![cfg_attr(not(feature = "why-profiler"), allow(dead_code))]

use std::time::Instant;

#[derive(Clone, Copy, PartialEq, Eq)]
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

/// Capture before the producer does any work; recording never invents a late start.
#[derive(Clone, Copy)]
pub struct ActionStart {
    pub at: Instant,
    pub origin: Origin,
}

impl ActionStart {
    pub fn current(window: &gpui::Window, fallback: Source) -> Self {
        Self::new(Origin::current(window, fallback))
    }

    pub fn new(origin: Origin) -> Self {
        Self {
            at: match origin {
                Origin::Dispatch(at) => at,
                Origin::Autonomous(_) => Instant::now(),
            },
            origin,
        }
    }

    #[cfg(test)]
    pub fn at(at: Instant, origin: Origin) -> Self {
        Self { at, origin }
    }
}

#[cfg(test)]
thread_local! {
    pub static WORK: std::cell::RefCell<Option<(&'static str, Instant, std::time::Duration)>> = const { std::cell::RefCell::new(None) };
}

/// A one-shot expensive operation at a producer's first work boundary.
#[cfg(test)]
pub fn test_work(site: &'static str) {
    WORK.with(|work| {
        let mut work = work.borrow_mut();
        if let Some((expected, began, elapsed)) = work.as_mut() {
            if *expected == site && elapsed.is_zero() {
                *began = Instant::now();
                std::thread::sleep(std::time::Duration::from_millis(12));
                *elapsed = began.elapsed();
            }
        }
    });
}
