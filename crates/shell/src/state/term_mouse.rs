//! Мышь терминала: выделение, отчёты программе, колесо, ссылки.

use alacritty_terminal::grid::Scroll;
use alacritty_terminal::term::TermMode;
use gpui::{Bounds, ClipboardItem, Context, MouseButton, Pixels, Window};

use crate::root::{RootView, TERM_CELL_H, TERM_CELL_W};
use crate::term::mouse::{self, MouseAction};

impl RootView {
    pub(crate) fn term_mouse_down(
        &mut self,
        ev: &gpui::MouseDownEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some([x, y, ..]) = crate::probe::registry::bounds_of("terminal") else {
            return;
        };
        let at = (
            (f32::from(ev.position.x) - x) / TERM_CELL_W,
            (f32::from(ev.position.y) - y) / TERM_CELL_H,
        );
        let Some(term) = self.active_terminal() else {
            return;
        };
        let (col, row, side) = term.cell_at(at.0, at.1);
        if let Some(button) = button_code(ev.button)
            && !ev.modifiers.shift
            && let Some(bytes) = mouse::report(
                term.mode(),
                MouseAction::Press(button),
                (col, row),
                ev.modifiers,
            )
        {
            term.selection_clear();
            term.write(&bytes);
            self.term.reported = Some((col, row));
            self.term.held = Some(button);
            cx.notify();
            return;
        }
        match ev.button {
            MouseButton::Left if ev.modifiers.control => {
                if let Some(url) = term.link_at(col, row) {
                    cx.open_url(&url);
                }
            }
            MouseButton::Left => {
                term.selection_start((col, row, side), ev.click_count);
                self.term.term_selecting = true;
            }
            // Правая кнопка — как в консоли Windows и VS Code: есть
            // выделение — копия, нет — вставка.
            MouseButton::Right => match term.selection_text() {
                Some(text) => {
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                    term.selection_clear();
                }
                None => {
                    if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                        self.terminal_paste(text);
                    }
                }
            },
            _ => {}
        }
        cx.notify();
    }

    /// Движение мыши по окну; `bounds` — границы сетки в этом кадре.
    pub(crate) fn term_mouse_move(
        &mut self,
        ev: &gpui::MouseMoveEvent,
        bounds: Bounds<Pixels>,
        cx: &mut Context<Self>,
    ) {
        let (selecting, held) = (self.term.term_selecting, self.term.held);
        if !selecting && held.is_none() && !bounds.contains(&ev.position) {
            return;
        }
        let x = f32::from(ev.position.x - bounds.origin.x) / TERM_CELL_W;
        let y = f32::from(ev.position.y - bounds.origin.y) / TERM_CELL_H;
        let last = self.term.reported;
        let Some(term) = self.active_terminal() else {
            return;
        };
        let (col, row, side) = term.cell_at(x, y);
        if selecting {
            // Кнопку отпустили вне окна — отпускание туда не пришло.
            if ev.pressed_button != Some(MouseButton::Left) {
                self.term.term_selecting = false;
                return;
            }
            // За краем сетки выделение тянет за собой историю.
            let beyond = if y < 0.0 {
                -y.floor() as i32
            } else {
                (f32::from(term.rows) - y).min(0.0).floor() as i32
            };
            if beyond != 0 {
                term.scroll(Scroll::Delta(beyond));
            }
            term.selection_update((col, row, side));
            cx.notify();
        } else if last != Some((col, row))
            && !ev.modifiers.shift
            && let Some(bytes) = mouse::report(
                term.mode(),
                MouseAction::Move(held),
                (col, row),
                ev.modifiers,
            )
        {
            term.write(&bytes);
            self.term.reported = Some((col, row));
        }
    }

    pub(crate) fn term_mouse_up(
        &mut self,
        ev: &gpui::MouseUpEvent,
        bounds: Bounds<Pixels>,
        cx: &mut Context<Self>,
    ) {
        self.term.term_selecting = false;
        let Some(button) = self
            .term
            .held
            .take_if(|b| Some(*b) == button_code(ev.button))
        else {
            return;
        };
        let x = f32::from(ev.position.x - bounds.origin.x) / TERM_CELL_W;
        let y = f32::from(ev.position.y - bounds.origin.y) / TERM_CELL_H;
        if let Some(term) = self.active_terminal() {
            let (col, row, _) = term.cell_at(x, y);
            let release = MouseAction::Release(button);
            if let Some(bytes) = mouse::report(term.mode(), release, (col, row), ev.modifiers) {
                term.write(&bytes);
                cx.notify();
            }
        }
    }

    pub(crate) fn term_wheel(&mut self, ev: &gpui::ScrollWheelEvent, cx: &mut Context<Self>) {
        let Some(mode) = self.active_terminal().map(|term| term.mode()) else {
            return;
        };
        // Щелчок колеса — столько строк, сколько задано в системе; программе
        // с мышью сообщается щелчок, строки она считает сама.
        let unit = if mode.intersects(TermMode::MOUSE_MODE) && !ev.modifiers.shift {
            3.0
        } else {
            1.0
        };
        // Тачпад шлёт доли строки: остаток копится до целой.
        let lines = self.term.wheel_rest
            + match ev.delta {
                gpui::ScrollDelta::Lines(d) => d.y,
                gpui::ScrollDelta::Pixels(d) => f32::from(d.y) / TERM_CELL_H,
            } / unit;
        let whole = lines.trunc();
        self.term.wheel_rest = lines - whole;
        let Some([x, y, ..]) = crate::probe::registry::bounds_of("terminal") else {
            return;
        };
        let Some(term) = self.active_terminal().filter(|_| whole != 0.0) else {
            return;
        };
        let (col, row, _) = term.cell_at(
            (f32::from(ev.position.x) - x) / TERM_CELL_W,
            (f32::from(ev.position.y) - y) / TERM_CELL_H,
        );
        match mouse::wheel(mode, whole as i32, (col, row), ev.modifiers) {
            Some(bytes) if !ev.modifiers.shift => term.write(&bytes),
            _ => term.scroll(Scroll::Delta(whole as i32)),
        }
        cx.notify();
    }
}

fn button_code(button: MouseButton) -> Option<u8> {
    match button {
        MouseButton::Left => Some(mouse::LEFT),
        MouseButton::Middle => Some(mouse::MIDDLE),
        MouseButton::Right => Some(mouse::RIGHT),
        MouseButton::Navigate(_) => None,
    }
}
