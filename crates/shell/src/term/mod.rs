//! Нативный терминал (Zed-путь): portable-pty (ConPTY) + alacritty_terminal
//! (VTE-парсер + grid). PTY локальный — не зависит от kamin-host (в оригинале
//! node-pty так же локален). Снимок экрана — `screen`, ввод — `keys`, `paste`
//! и `mouse`; рисует холст `ui/term_canvas.rs`.

pub mod colors;
mod io;
pub mod keys;
pub mod link;
pub mod mouse;
mod paste;
pub mod profiles;
mod proxy;
pub mod screen;
pub mod search;
pub mod spawn;

pub use crate::term::profiles::{ShellProfile, profile_by_id, profiles};
pub(crate) use proxy::Proxy;
use std::io::Write;
use std::sync::{Arc, Mutex};

use alacritty_terminal::grid::Scroll;
use alacritty_terminal::index::{Column, Line, Point, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::term::{Term, TermMode};

/// Размеры терминала (для Term::new + resize).
#[derive(Clone, Copy)]
pub(crate) struct Dims {
    pub(crate) cols: usize,
    pub(crate) rows: usize,
}

impl alacritty_terminal::grid::Dimensions for Dims {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

/// Живой терминал: grid под мьютексом + writer в PTY.
pub struct TermSession {
    /// Имя для событий процесса: индекс таба к их приходу мог сдвинуться.
    pub id: u64,
    pub term: Arc<Mutex<Term<Proxy>>>,
    pub(crate) writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub(crate) master: Box<dyn portable_pty::MasterPty + Send>,
    pub(crate) killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    pub(crate) shared: Arc<proxy::Shared>,
    pub cols: u16,
    pub rows: u16,
    pub profile: ShellProfile,
    pub cwd: Option<String>,
    pub(crate) started: std::time::Instant,
    /// Код завершения шелла; `None` — работает.
    pub exit: Option<u32>,
}

impl TermSession {
    /// Закрытие таба: прибить шелл (drop сам не убивает conhost).
    pub fn kill(&mut self) {
        if self.exit.is_none() {
            io::report("kill", self.killer.kill());
        }
    }

    /// Имя таба: заголовок от программы, без него — имя шелла.
    pub fn title(&self) -> String {
        self.shared
            .title()
            .unwrap_or_else(|| self.profile.label.clone())
    }

    pub fn mode(&self) -> TermMode {
        *self.term.lock().unwrap().mode()
    }

    /// Снимок экрана в цветах темы.
    pub fn screen(&self, ink: &colors::Ink) -> screen::Screen {
        self.shared.set_ink(*ink);
        screen::capture(&self.term.lock().unwrap(), ink)
    }

    /// Ячейка вьюпорта → точка grid (учёт display_offset).
    fn point(t: &Term<Proxy>, col: usize, row: usize) -> Point {
        Point::new(
            Line(row as i32 - t.grid().display_offset() as i32),
            Column(col),
        )
    }

    /// Ячейка под точкой, заданной в ячейках от угла сетки.
    pub fn cell_at(&self, x: f32, y: f32) -> (usize, usize, Side) {
        screen::cell_at(x, y, self.cols.into(), self.rows.into())
    }

    /// Начало выделения мышью: click_count 2 = слово, 3 = строка.
    pub fn selection_start(&mut self, (col, row, side): (usize, usize, Side), clicks: usize) {
        let ty = match clicks {
            2 => SelectionType::Semantic,
            n if n >= 3 => SelectionType::Lines,
            _ => SelectionType::Simple,
        };
        let mut t = self.term.lock().unwrap();
        let point = Self::point(&t, col, row);
        t.selection = Some(Selection::new(ty, point, side));
    }

    /// Расширение выделения при drag.
    pub fn selection_update(&mut self, (col, row, side): (usize, usize, Side)) {
        let mut t = self.term.lock().unwrap();
        let point = Self::point(&t, col, row);
        if let Some(sel) = t.selection.as_mut() {
            sel.update(point, side);
        }
    }

    /// Выделенный текст; простой щелчок ничего не выделяет.
    pub fn selection_text(&self) -> Option<String> {
        let text = self.term.lock().unwrap().selection_to_string()?;
        (!text.is_empty()).then_some(text)
    }

    pub fn selection_clear(&mut self) {
        self.term.lock().unwrap().selection = None;
    }

    /// Ссылка в ячейке: OSC 8 или адрес, написанный в тексте.
    pub fn link_at(&self, col: usize, row: usize) -> Option<String> {
        let t = self.term.lock().unwrap();
        link::at(&t, Self::point(&t, col, row))
    }

    /// Скроллбэк: `Delta(n)`, n>0 — вверх, в историю.
    pub fn scroll(&mut self, by: Scroll) {
        self.term.lock().unwrap().scroll_display(by);
    }

    /// Байты в PTY без побочных действий (отчёты мыши и фокуса).
    pub fn write(&mut self, bytes: &[u8]) {
        if self.exit.is_none() {
            io::report("write", io::write(&self.writer, bytes));
        }
    }

    /// Ввод пользователя: экран возвращается к концу вывода, выделение гаснет.
    pub fn input(&mut self, bytes: &[u8]) {
        {
            let mut t = self.term.lock().unwrap();
            t.selection = None;
            t.scroll_display(Scroll::Bottom);
        }
        self.write(bytes);
    }

    pub fn paste(&mut self, text: &str) {
        let bracketed = self.mode().contains(TermMode::BRACKETED_PASTE);
        self.input(&paste::paste_bytes(text, bracketed));
    }

    /// Программе с режимом 1004 (vim, tmux) сообщается фокус терминала.
    pub fn report_focus(&mut self, focused: bool) {
        if self.mode().contains(TermMode::FOCUS_IN_OUT) {
            self.write(if focused { b"\x1b[I" } else { b"\x1b[O" });
        }
    }

    /// Ресайз по размеру панели (в ячейках).
    pub fn resize(&mut self, cols: u16, rows: u16) {
        if cols == self.cols && rows == self.rows || cols < 4 || rows < 2 {
            return;
        }
        match io::resize(self.master.as_ref(), &self.term, cols, rows) {
            Ok(()) => {
                self.cols = cols;
                self.rows = rows;
                self.shared.set_size(cols, rows);
            }
            Err(error) => io::report("resize", Err(error)),
        }
    }
}
