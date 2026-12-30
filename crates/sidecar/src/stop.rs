//! Ending the host together with the window. The shell holds the host's stdin,
//! and closing it asks the host to save its settings and exit by itself. The
//! job still ends a host that does not answer.

use std::io::Write as _;
use std::process::{Child, ChildStdin};
use std::time::Duration;

use crate::HostState;

/// Why the window is gone. The host hands it to its extensions; a host that
/// is not told (the shell died) takes it for a break, not for an end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leaving {
    Closed,
    Update,
}

impl Leaving {
    /// An event frame of the host's own protocol (kamin-host/protocol.ts).
    fn frame(self) -> &'static [u8] {
        match self {
            Self::Closed => {
                b"{\"kind\":\"evt\",\"channel\":\"shell:leaving\",\"payload\":\"closed\"}\n"
            }
            Self::Update => {
                b"{\"kind\":\"evt\",\"channel\":\"shell:leaving\",\"payload\":\"update\"}\n"
            }
        }
    }
}

/// What became of the host that was asked to end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stopped {
    /// It has saved everything, or there was none.
    Clean,
    /// It is gone and reported that it did not save everything, or died.
    Failed,
    Running,
}

#[derive(Default)]
pub(crate) struct HostStdin {
    pipe: Option<ChildStdin>,
    stopping: bool,
    running: bool,
    /// The last run ended without success.
    failed: bool,
}

impl HostState {
    /// Tell the running host why it ends, start no other one and wait up to `limit`.
    pub fn stop(&self, limit: Duration, why: Leaving) -> Stopped {
        let mut stdin = self.stdin.lock().unwrap();
        stdin.stopping = true;
        if let Some(mut pipe) = stdin.pipe.take() {
            // A host that is already gone needs no reason.
            let _ = pipe.write_all(why.frame());
        }
        let (stdin, _) = self
            .ended
            .wait_timeout_while(stdin, limit, |stdin| stdin.running)
            .unwrap();
        match (stdin.running, stdin.failed) {
            (true, _) => Stopped::Running,
            (false, true) => Stopped::Failed,
            (false, false) => Stopped::Clean,
        }
    }

    /// End a host that did not answer to `stop`, with everything it has started.
    /// False when it is still there after `limit`.
    pub fn kill(&self, limit: Duration) -> bool {
        crate::job::end();
        let stdin = self.stdin.lock().unwrap();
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
    pub(crate) fn host_ended(&self, clean: bool) {
        let mut stdin = self.stdin.lock().unwrap();
        stdin.running = false;
        stdin.failed = !clean;
        drop(stdin);
        self.ended.notify_all();
    }
}
