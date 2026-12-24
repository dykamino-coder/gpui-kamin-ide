//! Ending the host together with the window. The shell holds the host's stdin,
//! and closing it asks the host to save its settings and exit by itself. The
//! job still ends a host that does not answer.

use std::process::{Child, ChildStdin};
use std::time::Duration;

use crate::HostState;

#[derive(Default)]
pub(crate) struct HostStdin {
    pipe: Option<ChildStdin>,
    stopping: bool,
    running: bool,
}

impl HostState {
    /// Ask the running host to exit, start no other one and wait up to `limit`.
    /// False when the host is still running then.
    pub fn stop(&self, limit: Duration) -> bool {
        let mut stdin = self.stdin.lock().unwrap();
        stdin.stopping = true;
        stdin.pipe = None;
        let (stdin, _) = self
            .ended
            .wait_timeout_while(stdin, limit, |stdin| stdin.running)
            .unwrap();
        !stdin.running
    }

    pub(crate) fn stopping(&self) -> bool {
        self.stdin.lock().unwrap().stopping
    }

    /// Keep the stdin of a new run. A run that started during `stop` gets its
    /// stdin closed at once.
    pub(crate) fn hold_stdin(&self, child: &mut Child) {
        let pipe = child.stdin.take();
        let mut stdin = self.stdin.lock().unwrap();
        stdin.pipe = if stdin.stopping { None } else { pipe };
        stdin.running = true;
    }

    /// The run is over.
    pub(crate) fn host_ended(&self) {
        self.stdin.lock().unwrap().running = false;
        self.ended.notify_all();
    }
}
