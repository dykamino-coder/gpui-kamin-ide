//! Состояние мыши над страницами — без CEF и окна, для `web/pointer.rs`.

use cef::MouseEvent;
use gpui::MouseButton;
use std::time::{Duration, Instant};

/// Не чаще ~60 раз в секунду: каждое движение — задача в поток CEF, сотни
/// таких задач в секунду подвешивали приложение.
pub(super) const MOVE_INTERVAL: Duration = Duration::from_millis(16);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct At {
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) mods: u32,
}

impl At {
    pub(super) fn new(x: f32, y: f32, mods: u32) -> Self {
        Self {
            x: x.round() as i32,
            y: y.round() as i32,
            mods,
        }
    }

    pub(super) fn event(self) -> MouseEvent {
        MouseEvent {
            x: self.x,
            y: self.y,
            modifiers: self.mods,
        }
    }
}

/// Что сделать после движения.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Moved {
    /// Страница, с которой курсор ушёл.
    pub(super) leave: Option<(String, At)>,
    /// Заказать отправку: номер заказа и сколько ждать.
    pub(super) send: Option<(u64, Duration)>,
}

pub(super) struct Pointer {
    over: Option<(String, At)>,
    /// Положение, которое странице ещё не отправлено.
    pending: Option<(String, At)>,
    /// Заказанная отправка. Нажатие её отменяет: оно само отдаёт положение.
    scheduled: Option<u64>,
    serial: u64,
    sent_at: Option<Instant>,
    held: Vec<(String, MouseButton)>,
    window_hovered: bool,
}

impl Pointer {
    pub(super) const fn new() -> Self {
        Self {
            over: None,
            pending: None,
            scheduled: None,
            serial: 0,
            sent_at: None,
            held: Vec::new(),
            window_hovered: false,
        }
    }

    pub(super) fn holds(&self, id: &str) -> bool {
        self.held.iter().any(|(view, _)| view == id)
    }

    pub(super) fn moved(&mut self, id: &str, at: At, now: Instant) -> Moved {
        if self.held.iter().any(|(view, _)| view != id) {
            return Moved::default();
        }
        let leave = match self.over.replace((id.to_owned(), at)) {
            Some((view, last)) if view == id => {
                if last == at {
                    return Moved::default();
                }
                None
            }
            previous => previous,
        };
        self.pending = Some((id.to_owned(), at));
        let send = self.scheduled.is_none().then(|| {
            self.serial += 1;
            self.scheduled = Some(self.serial);
            let since = self.sent_at.map_or(MOVE_INTERVAL, |sent| now - sent);
            (self.serial, MOVE_INTERVAL.saturating_sub(since))
        });
        Moved { leave, send }
    }

    pub(super) fn due(&mut self, serial: u64, now: Instant) -> Option<(String, At)> {
        if self.scheduled != Some(serial) {
            return None;
        }
        self.scheduled = None;
        self.sent_at = Some(now);
        self.pending.take()
    }

    /// Неотправленное положение, которое должно прийти раньше кнопки.
    pub(super) fn settle(&mut self, id: &str) -> Option<At> {
        self.scheduled = None;
        self.pending
            .take()
            .and_then(|(view, at)| (view == id).then_some(at))
    }

    pub(super) fn press(&mut self, id: &str, button: MouseButton, at: At) -> Option<At> {
        let before = self.settle(id);
        self.over = Some((id.to_owned(), at));
        self.held.push((id.to_owned(), button));
        before
    }

    /// `None` — эту кнопку нажимали не на странице `id`.
    pub(super) fn release(&mut self, id: &str, button: MouseButton) -> Option<Option<At>> {
        let count = self.held.len();
        self.held
            .retain(|(view, held)| view != id || *held != button);
        (self.held.len() != count).then(|| self.settle(id))
    }

    pub(super) fn held_buttons(&self, id: &str) -> Vec<MouseButton> {
        self.held
            .iter()
            .filter(|(view, _)| view == id)
            .map(|(_, button)| *button)
            .collect()
    }

    pub(super) fn leave(&mut self, id: &str) -> Option<At> {
        if self.holds(id) {
            return None;
        }
        let (_, at) = self.over.take_if(|(view, _)| view == id)?;
        self.settle(id);
        Some(at)
    }

    /// Курсор вышел за край окна: движения об этом не будет.
    pub(super) fn window_hover(&mut self, hovered: bool) -> Option<String> {
        let left = std::mem::replace(&mut self.window_hovered, hovered) && !hovered;
        left.then(|| self.over.as_ref().map(|(view, _)| view.clone()))?
    }

    pub(super) fn forget(&mut self, id: &str) {
        self.settle(id);
        self.over.take_if(|(view, _)| view == id);
        self.held.retain(|(view, _)| view != id);
    }
}

#[cfg(test)]
#[path = "pointer_tests.rs"]
mod tests;
