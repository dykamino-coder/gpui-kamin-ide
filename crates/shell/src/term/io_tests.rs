//! Отказы записи/flush и согласованность backend/grid без запуска процесса.

use super::*;
use alacritty_terminal::grid::Dimensions;

struct Writer {
    fail_write: bool,
    fail_flush: bool,
}
impl Write for Writer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.fail_write {
            Err(io::ErrorKind::BrokenPipe.into())
        } else {
            Ok(bytes.len().min(2))
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        if self.fail_flush {
            Err(io::ErrorKind::BrokenPipe.into())
        } else {
            Ok(())
        }
    }
}

#[test]
fn write_reports_partial_writes_and_both_failure_stages() {
    for (fail_write, fail_flush) in [(false, false), (true, false), (false, true)] {
        let mut writer = Writer {
            fail_write,
            fail_flush,
        };
        assert_eq!(
            write(&mut writer, b"terminal response").is_err(),
            fail_write || fail_flush
        );
    }
}

struct Master(bool);
impl MasterPty for Master {
    fn resize(&self, _: PtySize) -> anyhow::Result<()> {
        if self.0 {
            Err(anyhow::anyhow!("resize refused"))
        } else {
            Ok(())
        }
    }
    fn get_size(&self) -> anyhow::Result<PtySize> {
        Err(anyhow::anyhow!("unused"))
    }
    fn try_clone_reader(&self) -> anyhow::Result<Box<dyn io::Read + Send>> {
        Err(anyhow::anyhow!("unused"))
    }
    fn take_writer(&self) -> anyhow::Result<Box<dyn Write + Send>> {
        Err(anyhow::anyhow!("unused"))
    }
    #[cfg(unix)]
    fn process_group_leader(&self) -> Option<i32> {
        None
    }
    #[cfg(unix)]
    fn as_raw_fd(&self) -> Option<std::os::fd::RawFd> {
        None
    }
    #[cfg(unix)]
    fn tty_name(&self) -> Option<std::path::PathBuf> {
        None
    }
}

#[test]
fn failed_backend_resize_preserves_grid_for_retry() {
    let (tx, _) = smol::channel::unbounded();
    let (writer, _rx) = Input::channel(Events { id: 1, tx });
    let term = Arc::new(Mutex::new(Term::new(
        Default::default(),
        &Dims { cols: 80, rows: 24 },
        Proxy {
            writer,
            shared: Default::default(),
        },
    )));
    assert!(resize(&Master(true), &term, 100, 30).is_err());
    {
        let grid = term.lock().unwrap();
        assert_eq!((grid.columns(), grid.screen_lines()), (80, 24));
    }
    resize(&Master(false), &term, 100, 30).unwrap();
    let grid = term.lock().unwrap();
    assert_eq!((grid.columns(), grid.screen_lines()), (100, 30));
}

#[test]
fn slow_pty_does_not_block_producers_and_preserves_fifo() {
    struct Slow(mpsc::Sender<Vec<u8>>, mpsc::Receiver<()>);
    impl Write for Slow {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0.send(b.to_vec()).unwrap();
            self.1.recv().unwrap();
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let (tx, errors) = smol::channel::unbounded();
    let events = Events { id: 7, tx };
    let (input, rx) = Input::channel(events.clone());
    let (sent, bytes) = mpsc::channel();
    let (release, gate) = mpsc::channel();
    let worker =
        std::thread::spawn(move || pump(Slow(sent, gate), rx, events, &Default::default()));
    let data = vec![42; 1048576];
    let start = std::time::Instant::now();
    input.send(&data, &Default::default());
    eprintln!("paste enqueue {:?}", start.elapsed());
    assert_eq!(bytes.recv().unwrap(), data);
    input.send(b"reply", &Default::default());
    input.send(b"next", &Default::default());
    input.send(&vec![0; MAX_BYTES], &Default::default());
    assert!(matches!(
        errors.try_recv(),
        Ok(ShellEvent::Term(TermEvent::TermError {
            id: 7,
            op: "write",
            ..
        }))
    ));
    for expected in [b"reply".as_slice(), b"next"] {
        release.send(()).unwrap();
        assert_eq!(bytes.recv().unwrap(), expected);
    }
    release.send(()).unwrap();
    drop(input);
    worker.join().unwrap();
}

#[test]
fn in_flight_broken_pipe_is_suppressed_only_after_confirmed_exit() {
    use std::sync::atomic::Ordering;
    struct Race<'a>(&'a super::super::Shared, bool, io::ErrorKind);
    impl Write for Race<'_> {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            self.0.exited.store(self.1, Ordering::Release);
            Err(self.2.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    for (exit, kind, report) in [
        (true, io::ErrorKind::BrokenPipe, false),
        (false, io::ErrorKind::BrokenPipe, true),
        (true, io::ErrorKind::PermissionDenied, true),
    ] {
        let shared = Default::default();
        let (tx, errors) = smol::channel::unbounded();
        let events = Events { id: 7, tx };
        let (writer, packets) = Input::channel(events.clone());
        writer.send(b"pending", &shared);
        drop(writer);
        pump(Race(&shared, exit, kind), packets, events, &shared);
        assert_eq!(errors.len(), usize::from(report));
    }
}
