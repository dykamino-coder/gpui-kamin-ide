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
mod process;
pub mod profiles;
mod proxy;
mod reader;
pub mod screen;
pub mod search;
mod snapshot;
pub mod spawn;

pub use crate::term::profiles::{ShellProfile, profile_by_id, profiles};
pub(crate) use proxy::{Proxy, Shared};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Arc, Mutex};

use alacritty_terminal::grid::{Dimensions as _, Scroll};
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
    writer: io::Input,
    control: std::sync::mpsc::Sender<spawn::Control>,
    cache: snapshot::Cache,
    pub error: Option<String>,
    pub failed: bool,
    pub(crate) shared: Arc<proxy::Shared>,
    pub cols: u16,
    pub rows: u16,
    pub profile: ShellProfile,
    pub cwd: Option<String>,
    /// Код завершения шелла; `None` — работает.
    pub exit: Option<u32>,
}

impl Drop for TermSession {
    fn drop(&mut self) {
        let _ = self.control.send(spawn::Control::Stop);
    }
}

impl TermSession {
    pub fn acknowledge_title(&self) {
        self.shared.title_pending.store(false, SeqCst);
    }

    pub fn show(&self, visible: bool) {
        if self.shared.visible.swap(visible, SeqCst) && !visible {
            self.cache.take();
            self.shared.pending.store(false, SeqCst);
        }
    }

    pub fn invalidate(&self) {
        self.shared.dirty.store(true, SeqCst);
    }

    pub fn title(&self) -> String {
        self.shared
            .title()
            .unwrap_or_else(|| self.profile.label.clone())
    }

    pub fn mode(&self) -> TermMode {
        TermMode::from_bits_retain(self.shared.mode.load(SeqCst))
    }

    fn point(t: &Term<Proxy>, col: usize, row: usize) -> Point {
        Point::new(
            Line(row.min(t.screen_lines() - 1) as i32 - t.grid().display_offset() as i32),
            Column(col.min(t.columns() - 1)),
        )
    }

    /// Ячейка под точкой, заданной в ячейках от угла сетки.
    pub fn cell_at(&self, x: f32, y: f32) -> (usize, usize, Side) {
        cell_at(x, y, self.cols.into(), self.rows.into())
    }

    /// Начало выделения мышью: click_count 2 = слово, 3 = строка.
    pub fn selection_start(&mut self, (col, row, side): (usize, usize, Side), clicks: usize) {
        let ty = match clicks {
            2 => SelectionType::Semantic,
            n if n >= 3 => SelectionType::Lines,
            _ => SelectionType::Simple,
        };
        self.invalidate();
        let mut t = self.term.lock().unwrap();
        let point = Self::point(&t, col, row);
        t.selection = Some(Selection::new(ty, point, side));
    }

    /// Расширение выделения при drag.
    pub fn selection_update(&mut self, (col, row, side): (usize, usize, Side)) {
        self.invalidate();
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
        self.invalidate();
        self.term.lock().unwrap().selection = None;
    }

    /// Ссылка в ячейке: OSC 8 или адрес, написанный в тексте.
    pub fn link_at(&self, col: usize, row: usize) -> Option<String> {
        let t = self.term.lock().unwrap();
        link::at(&t, Self::point(&t, col, row))
    }

    /// Скроллбэк: `Delta(n)`, n>0 — вверх, в историю.
    pub fn scroll(&mut self, by: Scroll) {
        self.invalidate();
        self.term.lock().unwrap().scroll_display(by);
    }

    /// Байты в PTY без побочных действий (отчёты мыши и фокуса).
    pub fn write(&mut self, bytes: &[u8]) {
        if self.exit.is_none() && !self.shared.exited.load(SeqCst) {
            self.writer.send(bytes, &self.shared);
        }
    }

    /// Ввод пользователя: экран возвращается к концу вывода, выделение гаснет.
    pub fn input(&mut self, bytes: &[u8]) {
        self.invalidate();
        self.shared.reset.store(true, SeqCst);
        if let Ok(mut t) = self.term.try_lock() {
            self.shared.reset.store(false, SeqCst);
            t.selection = None;
            t.scroll_display(Scroll::Bottom);
        }
        self.write(bytes);
    }

    pub fn paste_if_allowed(&mut self, text: &str, approved: bool) -> bool {
        let bracketed = self.mode().contains(TermMode::BRACKETED_PASTE);
        let Some(bytes) = paste::prepare(text, bracketed, approved) else {
            return false;
        };
        self.input(&bytes);
        true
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
        if !self.shared.request_resize(cols, rows)
            || self.control.send(spawn::Control::Resize).is_ok()
        {
            self.cols = cols;
            self.rows = rows;
        }
    }
}

pub(crate) fn cell_at(x: f32, y: f32, cols: usize, rows: usize) -> (usize, usize, Side) {
    let col = x.max(0.0);
    let side = if col.fract() < 0.5 && (col as usize) < cols {
        Side::Left
    } else {
        Side::Right
    };
    (
        (col as usize).min(cols.saturating_sub(1)),
        (y.max(0.0) as usize).min(rows.saturating_sub(1)),
        side,
    )
}
