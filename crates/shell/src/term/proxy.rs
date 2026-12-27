//! Ответы эмулятора программе и сообщения окну.

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

use alacritty_terminal::event::{Event, EventListener, WindowSize};

use super::colors::{Ink, to_rgb};
use super::io;
use crate::events::TermEvent;

use crate::root::{TERM_CELL_H, TERM_CELL_W};

/// То, что поток чтения и окно видят оба. Grid в это время под мьютексом,
/// поэтому размер и цвета лежат отдельно от него.
#[derive(Default)]
pub(crate) struct Shared {
    pub exited: AtomicBool,
    pub dirty: AtomicBool,
    pub visible: AtomicBool,
    pub pending: AtomicBool,
    pub title_pending: AtomicBool,
    pub reset: AtomicBool,
    pub mode: AtomicU32,
    title: Mutex<Option<String>>,
    /// cols << 16 | rows.
    size: AtomicU32,
    resize: AtomicU32,
    fg: AtomicU32,
    bg: AtomicU32,
    cursor: AtomicU32,
}

impl Shared {
    // A single marker occupies the FIFO until the worker takes the latest dimensions.
    pub(super) fn request_resize(&self, cols: u16, rows: u16) -> bool {
        self.resize
            .swap(u32::from(cols) << 16 | u32::from(rows), SeqCst)
            == 0
    }
    pub(super) fn take_resize(&self) -> (u16, u16) {
        let size = self.resize.swap(0, SeqCst);
        ((size >> 16) as u16, size as u16)
    }

    pub(super) fn publish(&self, term: &alacritty_terminal::Term<Proxy>) {
        self.mode.store(term.mode().bits(), SeqCst);
    }

    pub(super) fn changed(&self, events: &io::Events) {
        self.dirty.store(true, SeqCst);
        if self.visible.load(SeqCst) && !self.pending.swap(true, SeqCst) {
            events.send(TermEvent::TermWakeup {
                id: events.id,
                title: false,
            });
        }
    }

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
    pub(super) writer: io::Input,
    pub(super) shared: Arc<Shared>,
}

impl Proxy {
    fn reply(&self, text: &str) {
        if !self.shared.exited.load(SeqCst) {
            self.writer.send(text.as_bytes(), &self.shared);
        }
    }

    fn set_title(&self, title: Option<String>) {
        if let Ok(mut slot) = self.shared.title.lock() {
            let next = title.as_deref().and_then(shown_title);
            if *slot != next {
                *slot = next;
                if !self.shared.title_pending.swap(true, SeqCst) {
                    self.writer.events.send(TermEvent::TermWakeup {
                        id: self.writer.events.id,
                        title: true,
                    });
                }
            }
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
                self.writer.events.send(TermEvent::TermClipboard(text));
            }
            _ => {}
        }
    }
}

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

    #[test]
    fn output_burst_has_one_pending_signal_only_when_visible() {
        let (tx, rx) = smol::channel::unbounded();
        let events = io::Events { id: 3, tx };
        let shared = Shared::default();
        for _ in 0..8192 {
            shared.changed(&events);
        }
        assert!(rx.is_empty());
        shared.visible.store(true, SeqCst);
        for _ in 0..8192 {
            shared.changed(&events);
        }
        assert_eq!(rx.len(), 1);
        assert!(matches!(
            rx.try_recv(),
            Ok(crate::host_link::ShellEvent::Term(TermEvent::TermWakeup {
                id: 3,
                title: false
            }))
        ));
        shared.pending.store(false, SeqCst);
        shared.changed(&events);
        assert_eq!(rx.len(), 1);
    }
}
