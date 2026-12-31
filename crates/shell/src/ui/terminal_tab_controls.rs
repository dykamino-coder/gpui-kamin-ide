//! Ширина вкладки терминала и кнопки прокрутки их полосы.

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::ui::pane::{self, Face, SMALL};
use gpui::AnyElement;
use kamin_theme::Palette;
use smol::channel::Sender;

/// How much a tab takes on average: the strip counts on it when it decides
/// whether the buttons are needed.
pub(crate) const TAB_W: f32 = 134.0;

/// Шеврон прокрутки полосы табов.
pub(crate) fn scroll_btn(
    id: &'static str,
    icon: &str,
    enabled: bool,
    delta: i32,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let tx = tx.clone();
    let tip = if delta < 0 {
        "Earlier terminals"
    } else {
        "Later terminals"
    };
    pane::button(id, icon, tip, SMALL, Face::of(enabled), p, move |cx| {
        cx.stop_propagation();
        let _ = tx.try_send(ShellEvent::Term(TermEvent::TermTabScroll(delta)));
    })
}
