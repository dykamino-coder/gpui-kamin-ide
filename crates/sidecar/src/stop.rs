//! Ending the host together with the window. The shell holds the host's stdin,
//! and closing it asks the host to save its settings and exit by itself. The
//! job still ends a host that does not answer.

use std::process::{Child, ChildStdin};

use crate::HostState;

#[derive(Default)]
pub(crate) struct HostStdin {
    pipe: Option<ChildStdin>,
    stopping: bool,
}

impl HostState {
    /// Ask the running host to exit and start no other one.
    pub fn stop(&self) {
        let mut stdin = self.stdin.lock().unwrap();
        stdin.stopping = true;
        stdin.pipe = None;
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
    }
}
