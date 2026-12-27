//! Bound synchronous waits for helpers. Only terminate a child we spawned.
use std::io;
use std::process::{Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

pub fn status(command: &mut Command) -> io::Result<ExitStatus> {
    run(command, Duration::from_secs(30))
}

pub fn run(command: &mut Command, timeout: Duration) -> io::Result<ExitStatus> {
    let mut child = command.stdin(Stdio::null()).spawn()?;
    let result = wait(timeout, || child.try_wait());
    if result.is_err() {
        let _ = child.kill();
        let _ = child.try_wait();
    }
    result
}

pub(crate) fn wait<T>(
    timeout: Duration,
    mut poll: impl FnMut() -> io::Result<Option<T>>,
) -> io::Result<T> {
    let started = Instant::now();
    loop {
        if let Some(done) = poll()? {
            return Ok(done);
        }
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "installer helper timed out",
            ));
        }
        std::thread::sleep(remaining.min(Duration::from_millis(25)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn child_without_exit_is_bounded() {
        assert_eq!(
            wait::<()>(Duration::ZERO, || Ok(None)).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert_eq!(wait(Duration::ZERO, || Ok(Some(7))).unwrap(), 7);
    }
}
