//! Reserve the tab synchronously. Its control worker owns all native handles.

use super::io::{self, Events, Input, Packet};
use super::{Dims, Proxy, ShellProfile, TermSession, proxy::Shared};
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use alacritty_terminal::term::{Config, Term};
use alacritty_terminal::vte::ansi::{CursorShape, CursorStyle};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use smol::channel::Sender;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub(super) enum Control {
    Resize,
    Stop,
    Exited(u32, std::time::Duration),
}

pub(crate) struct Job {
    profile: ShellProfile,
    cwd: Option<String>,
    events: Events,
    term: Arc<Mutex<Term<Proxy>>>,
    shared: Arc<Shared>,
    input: mpsc::Receiver<Packet>,
    writer: Input,
    commands: mpsc::Receiver<Control>,
    status: mpsc::Sender<Control>,
}

impl TermSession {
    pub fn spawn(
        profile: &ShellProfile,
        cwd: Option<&str>,
        tx: Sender<ShellEvent>,
    ) -> anyhow::Result<Self> {
        let (session, job) = Self::reserve(profile, cwd, tx);
        let events = job.events.clone();
        std::thread::Builder::new()
            .name("kamin-term-control".into())
            .spawn(move || {
                if let Err(error) = job.run() {
                    events.error("spawn", error);
                }
            })?;
        Ok(session)
    }

    fn reserve(profile: &ShellProfile, cwd: Option<&str>, tx: Sender<ShellEvent>) -> (Self, Job) {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let events = Events { id, tx };
        let (writer, input) = Input::channel(events.clone());
        let (control, commands) = mpsc::channel();
        let shared = Arc::new(Shared::default());
        shared.set_size(100, 30);
        let config = Config {
            scrolling_history: 5000,
            default_cursor_style: CursorStyle {
                shape: CursorShape::Block,
                blinking: true,
            },
            ..Config::default()
        };
        let term = Arc::new(Mutex::new(Term::new(
            config,
            &Dims {
                cols: 100,
                rows: 30,
            },
            Proxy {
                writer: writer.clone(),
                shared: shared.clone(),
            },
        )));
        shared.publish(&term.lock().unwrap());
        let cwd = cwd.map(str::to_owned);
        let job = Job {
            profile: profile.clone(),
            cwd: cwd.clone(),
            events,
            term: term.clone(),
            shared: shared.clone(),
            input,
            writer: writer.clone(),
            commands,
            status: control.clone(),
        };
        (
            Self {
                id,
                term,
                writer,
                control,
                shared,
                cols: 100,
                rows: 30,
                profile: profile.clone(),
                cwd,
                exit: None,
                error: None,
                failed: false,
                cache: Default::default(),
            },
            job,
        )
    }
}

impl Job {
    fn run(self) -> anyhow::Result<()> {
        let pty = native_pty_system().openpty(PtySize {
            rows: 30,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let mut cmd = CommandBuilder::new(&self.profile.program);
        for a in &self.profile.args {
            cmd.arg(a);
        }
        if let Some(cwd) = &self.cwd {
            cmd.cwd(cwd);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "KaminIDE");
        cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
        let mut child = pty.slave.spawn_command(cmd)?;
        let started = std::time::Instant::now();
        drop(pty.slave);
        let mut killer = match super::process::killer(child.as_ref()) {
            Ok(killer) => killer,
            Err(error) => {
                let _ = child.kill();
                return Err(error.into());
            }
        };
        let mut master = Some(pty.master);
        let events = self.events.clone();
        let result = (|| -> anyhow::Result<()> {
            let writer = master.as_ref().unwrap().take_writer()?;
            let reader = master.as_ref().unwrap().try_clone_reader()?;
            let (grid, shared, read) = (self.term.clone(), self.shared.clone(), events.clone());
            let drain = std::thread::Builder::new()
                .name("kamin-term-read".into())
                .spawn(move || super::reader::run(reader, grid, shared, read))?;
            let write = events.clone();
            let lifecycle = self.shared.clone();
            std::thread::Builder::new()
                .name("kamin-term-write".into())
                .spawn(move || io::pump(writer, self.input, write, &lifecycle))?;
            let wait = events.clone();
            let status_flag = self.shared.clone();
            std::thread::Builder::new()
                .name("kamin-term-wait".into())
                .spawn(move || {
                    let status = child.wait().map(|status| status.exit_code());
                    if status.is_ok() {
                        status_flag.exited.store(true, Ordering::Release);
                        self.writer.finish();
                    }
                    report_wait(&wait, &self.status, status, started.elapsed());
                })?;
            loop {
                let (cols, rows) = match self.commands.recv() {
                    Ok(Control::Resize) => self.shared.take_resize(),
                    Ok(Control::Exited(code, elapsed)) => {
                        // Closing ConPTY produces EOF. Drain the final bytes before allowing restart.
                        drop(master.take());
                        if drain.join().is_err() {
                            events.error("read", "reader panicked");
                        }
                        events.send(TermEvent::TermExited {
                            id: events.id,
                            code,
                            elapsed,
                        });
                        break;
                    }
                    _ => break,
                };
                match io::resize(master.as_deref().unwrap(), &self.term, cols, rows) {
                    Ok(()) => {
                        self.shared.set_size(cols, rows);
                        self.shared.changed(&events);
                    }
                    Err(error) => events.error("resize", error),
                }
            }
            Ok(())
        })();
        if !self.shared.exited.load(Ordering::Acquire)
            && let Err(error) = killer.kill()
        {
            events.error("kill", error);
        }
        result
    }
}

fn report_wait(
    events: &Events,
    tx: &mpsc::Sender<Control>,
    status: std::io::Result<u32>,
    elapsed: std::time::Duration,
) {
    match status {
        Ok(code) => {
            let _ = tx.send(Control::Exited(code, elapsed));
        }
        Err(error) => events.error("wait", error),
    }
}

#[cfg(test)]
#[path = "spawn_tests.rs"]
pub(crate) mod tests;
