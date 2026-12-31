//! The notes of the program, one above another in the lower right corner: a sign
//! of how serious it is, a title, a text, what can be done about it.

use std::collections::HashMap;
use std::sync::Arc;

use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
mod card;
pub(crate) mod stand;
use card::toast_card;

/// Каунтдаун не-sticky тоста (оригинал: 8s, пауза на ховере).
pub const TOAST_MS: u32 = 8000;
/// Длительность slide-in/out; после slide-out `ToastGone` удаляет карту.
pub const TOAST_OUT_MS: u64 = 180;
/// Длинное сообщение переносится внутри
/// карточки, а не растягивает её в одну строку за край слота (NEW-NOTIFY-ONE-LINE).
pub const TOAST_MAX_W: f32 = 350.0;
/// Сообщение — до 4 строк, заголовок — до 2, дальше многоточие: стопка
/// из нескольких длинных тостов остаётся в окне (как у VS Code).
const MESSAGE_LINES: usize = 4;
const TITLE_LINES: usize = 2;

pub use super::toast_timer::ToastTimer;

pub type ToastTimers = HashMap<String, Arc<ToastTimer>>;

/// Тост (аналог Notification) в стеке RootView.
#[derive(Clone, Default)]
pub struct Toast {
    pub id: String,
    pub severity: String, // info|success|warning|error
    pub title: Option<String>,
    pub message: String,
    pub actions: Vec<String>,
    pub sticky: bool,
    /// Заказанный каунтдаун не-sticky тоста; `None` — `TOAST_MS`. Нужен,
    /// чтобы transient-уведомление с кнопкой и длительность вебвью
    /// не терялись по дороге в общий стек.
    pub duration_ms: Option<u32>,
}

impl Toast {
    /// A draft preview is private to the window and has no log entry.
    pub(crate) const UNSENT_ID: &'static str = "session-unsent";

    /// Время жизни не-sticky тоста без ховер-пауз.
    pub fn life_ms(&self) -> u32 {
        self.duration_ms.unwrap_or(TOAST_MS)
    }
}

fn severity_icon(sev: &str) -> &'static str {
    match sev {
        "success" => "circle-check",
        "warning" => "triangle-alert",
        "error" => "circle-x",
        _ => "info",
    }
}

fn severity_color(sev: &str, p: &Palette) -> gpui::Rgba {
    match sev {
        "success" => rgba(p.accent_green),
        "warning" => rgba(p.accent_yellow),
        "error" => rgba(p.accent_red),
        _ => rgba(p.accent_blue),
    }
}

/// Стек тостов — фиксирован снизу-справа. Пустой → пустой div.
pub fn toasts(
    items: &[Toast],
    timers: &HashMap<String, Arc<ToastTimer>>,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> gpui::Div {
    // Позицию задаёт overlay-обёртка (absolute у нулевого anchor сжимал
    // карты в интринсик-ширину)
    let mut stack = div()
        .relative()
        .child(crate::probe::registry::probe_area("ov-toasts"))
        .max_w(px(TOAST_MAX_W))
        .flex()
        .flex_col()
        // Узкие карты держатся правого края стопки.
        .items_end()
        .gap(px(m::SPACE_2));
    for t in items {
        stack = stack.child(toast_card(t, timers.get(&t.id), tx, p));
    }
    stack
}

#[cfg(test)]
mod interactions;
#[cfg(test)]
mod tests;
