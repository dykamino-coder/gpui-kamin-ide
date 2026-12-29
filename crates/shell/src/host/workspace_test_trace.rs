//! Failure diagnostics for the real workspace connection fixture, test builds only.
use std::sync::Mutex;
use std::time::Instant;

struct Trace {
    start: Instant,
    events: Vec<String>,
}
static TRACE: Mutex<Option<Trace>> = Mutex::new(None);

pub(super) struct Recording;
impl Recording {
    pub(super) fn start() -> Self {
        *TRACE.lock().unwrap() = Some(Trace {
            start: Instant::now(),
            events: Vec::new(),
        });
        record(format_args!(
            "runner cpus={:?} NUMBER_OF_PROCESSORS={:?} RUST_TEST_THREADS={:?}",
            std::thread::available_parallelism(),
            crate::environment::var("NUMBER_OF_PROCESSORS"),
            crate::environment::var("RUST_TEST_THREADS")
        ));
        Self
    }

    pub(super) fn snapshot(&self) -> String {
        TRACE.lock().unwrap().as_ref().unwrap().events.join("\n")
    }
}
impl Drop for Recording {
    fn drop(&mut self) {
        *TRACE.lock().unwrap() = None;
    }
}

pub(super) fn record(event: std::fmt::Arguments<'_>) {
    if let Some(trace) = TRACE.lock().unwrap().as_mut() {
        trace.events.push(format!(
            "#{} +{:?} {:?}: {event}",
            trace.events.len(),
            trace.start.elapsed(),
            std::thread::current().id()
        ));
    }
}
