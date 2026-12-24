//! Ответы эмулятора программе и сообщения окну.

use std::io::Write;
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

use alacritty_terminal::event::{Event, EventListener, WindowSize};
use smol::channel::Sender;

use super::colors::{Ink, to_rgb};
use super::io;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::root::{TERM_CELL_H, TERM_CELL_W};

/// То, что поток чтения и окно видят оба. Grid в это время под мьютексом,
/// поэтому размер и цвета лежат отдельно от него.
#[derive(Default)]
pub(crate) struct Shared {
    title: Mutex<Option<String>>,
    /// cols << 16 | rows.
    size: AtomicU32,
    fg: AtomicU32,
    bg: AtomicU32,
    cursor: AtomicU32,
}

impl Shared {
    pub(crate) fn title(&self) -> Option<String> {
        self.title.lock().ok()?.clone()
    }

    pub(super) fn set_size(&self, cols: u16, rows: u16) {
        self.size
            .store(u32::from(cols) << 16 | u32::from(rows), Relaxed);
    }

    pub(super) fn set_ink(&self, ink: Ink) {
        self.fg.store(ink.fg, Relaxed);
        self.bg.store(ink.bg, Relaxed);
        self.cursor.store(ink.cursor, Relaxed);
    }

    fn ink(&self) -> Ink {
        Ink {
            fg: self.fg.load(Relaxed),
            bg: self.bg.load(Relaxed),
            cursor: self.cursor.load(Relaxed),
        }
    }
}

/// Прокси событий alacritty. Запросы программы (DSR/CPR, цвета, размер)
/// получают ответ сразу: без него PSReadLine и vim ВИСНУТ в ожидании.
#[derive(Clone)]
pub struct Proxy {
    pub(super) tx: Sender<ShellEvent>,
    pub(super) writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub(super) shared: Arc<Shared>,
}

impl Proxy {
    fn reply(&self, text: &str) {
        io::report("reply", io::write(&self.writer, text.as_bytes()));
    }

    fn set_title(&self, title: Option<String>) {
        if let Ok(mut slot) = self.shared.title.lock() {
            *slot = title.as_deref().and_then(shown_title);
        }
    }
}

impl EventListener for Proxy {
    fn send_event(&self, event: Event) {
        match event {
            Event::PtyWrite(text) => self.reply(&text),
            Event::ColorRequest(index, format) => {
                self.reply(&format(to_rgb(self.shared.ink().indexed(index))));
            }
            Event::TextAreaSizeRequest(format) => {
                let size = self.shared.size.load(Relaxed);
                self.reply(&format(WindowSize {
                    num_lines: size as u16,
                    num_cols: (size >> 16) as u16,
                    cell_width: TERM_CELL_W.round() as u16,
                    cell_height: TERM_CELL_H.round() as u16,
                }));
            }
            Event::Title(title) => self.set_title(Some(title)),
            Event::ResetTitle => self.set_title(None),
            // OSC 52: программа (vim, tmux по ssh) кладёт текст в буфер обмена.
            // Чтение буфера ей не разрешено.
            Event::ClipboardStore(_, text) => {
                let _ = self
                    .tx
                    .try_send(ShellEvent::Term(TermEvent::TermClipboard(text)));
                return;
            }
            _ => {}
        }
        let _ = self.tx.try_send(ShellEvent::Term(TermEvent::TermWakeup));
    }
}

/// Заголовок для таба. Windows сам ставит им путь к exe шелла — тогда имя
/// профиля понятнее.
fn shown_title(title: &str) -> Option<String> {
    let title = title.trim();
    let path = title.to_ascii_lowercase();
    (!title.is_empty() && !path.ends_with(".exe")).then(|| title.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shell_path_is_not_a_title() {
        assert_eq!(shown_title(r"C:\Windows\System32\cmd.exe "), None);
        assert_eq!(shown_title("  "), None);
        assert_eq!(shown_title("vim notes.md").as_deref(), Some("vim notes.md"));
    }
}
