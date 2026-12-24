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
        let writer: Mutex<Box<dyn Write + Send>> = Mutex::new(Box::new(Writer {
            fail_write,
            fail_flush,
        }));
        assert_eq!(
            write(&writer, b"terminal response").is_err(),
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
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(Box::new(io::sink())));
    let term = Arc::new(Mutex::new(Term::new(
        Default::default(),
        &Dims { cols: 80, rows: 24 },
        Proxy {
            tx,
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
