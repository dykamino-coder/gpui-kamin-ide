//! Запуск PTY-сессии терминала.

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::term::profiles::ShellProfile;
use crate::term::proxy::Shared;
use crate::term::{Dims, Proxy, TermSession};
use alacritty_terminal::term::{Config, Term};
use alacritty_terminal::vte::ansi::{CursorShape, CursorStyle, Processor};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use smol::channel::Sender;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

impl TermSession {
    /// Спавн шелла по профилю в cwd.
    pub fn spawn(
        profile: &ShellProfile,
        cwd: Option<&str>,
        tx: Sender<ShellEvent>,
    ) -> anyhow::Result<TermSession> {
        let (cols, rows) = (100u16, 30u16);
        let pty = native_pty_system().openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let mut cmd = CommandBuilder::new(&profile.program);
        for a in &profile.args {
            cmd.arg(a);
        }
        if let Some(cwd) = cwd {
            cmd.cwd(cwd);
        }
        // По ним программы узнают, что терминал понимает (цвета 24 бит).
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "KaminIDE");
        cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
        let child = pty.slave.spawn_command(cmd)?;
        drop(pty.slave); // обязательный drop: иначе вывод/EOF зависают
        let writer: Arc<Mutex<Box<dyn Write + Send>>> =
            Arc::new(Mutex::new(pty.master.take_writer()?));
        let mut reader = pty.master.try_clone_reader()?;
        let shared = Arc::new(Shared::default());
        shared.set_size(cols, rows);

        // `scrollback: 5000`, `cursorBlink: true` (`TerminalSession.tsx`)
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
                cols: cols as usize,
                rows: rows as usize,
            },
            Proxy {
                tx: tx.clone(),
                writer: writer.clone(),
                shared: shared.clone(),
            },
        )));

        // Читатель PTY: байты → VTE-парсер → grid → notify
        {
            let (term, tx) = (term.clone(), tx.clone());
            std::thread::Builder::new()
                .name("kamin-term-read".into())
                .spawn(move || {
                    let mut parser: Processor = Processor::new();
                    let mut buf = [0u8; 8192];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let mut t = term.lock().unwrap();
                                parser.advance(&mut *t, &buf[..n]);
                                drop(t);
                                let _ = tx.try_send(ShellEvent::Term(TermEvent::TermWakeup));
                            }
                        }
                    }
                })?;
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let killer = child.clone_killer();
        watch(id, child, tx)?;

        Ok(TermSession {
            id,
            term,
            writer,
            master: pty.master,
            killer,
            shared,
            cols,
            rows,
            profile: profile.clone(),
            cwd: cwd.map(str::to_string),
            started: std::time::Instant::now(),
            exit: None,
        })
    }
}

/// Ждать конца шелла. ConPTY после него держит трубу открытой, и читатель
/// PTY о завершении не узнаёт — ждём сам процесс.
fn watch(
    id: u64,
    mut child: Box<dyn portable_pty::Child + Send + Sync>,
    tx: Sender<ShellEvent>,
) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("kamin-term-wait".into())
        .stack_size(64 * 1024)
        .spawn(move || {
            let code = child.wait().map_or(1, |status| status.exit_code());
            let _ = tx.try_send(ShellEvent::Term(TermEvent::TermExited { id, code }));
        })?;
    Ok(())
}
