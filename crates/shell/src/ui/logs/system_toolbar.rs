//! Тулбар панели System log: поиск, фильтр уровней, «очистить».

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::logs::parts::{capitalize, filter_input, tool_btn};
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{Entity, SharedString, div, px};
use gpui_component::input::InputState;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn toolbar(
    filter: Option<(&Entity<InputState>, String)>,
    search_focused: bool,
    level: &'static str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Div {
    // `.toolbar` — gap 8, padding 0 0 8: [search][levels][clear]
    let mut toolbar = div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .flex_shrink_0()
        .pb(px(m::SPACE_2));
    if let Some((inp, _)) = filter.as_ref() {
        toolbar = toolbar.child(filter_input(inp, search_focused, p));
    }
    let strip = pane::switch_strip("log-levels");
    let mut levels = pane::switch(strip, p);
    for l in ["all", "error", "warning", "info"] {
        let tx = tx.clone();
        let id = SharedString::from(format!("syslog-lvl-{l}"));
        levels = levels.child(
            pane::switch_item(strip, id.clone(), capitalize(l), level == l, p)
                .focus_ring(&id, 7.0, rgba(p.accent_primary))
                .on_press(move |_, _| {
                    let _ = tx.try_send(ShellEvent::Cz(CzEvent::SetSysLogLevel(l)));
                }),
        );
    }
    let tx = tx.clone();
    toolbar.child(levels.child(strip.layer())).child(tool_btn(
        "syslog-clear",
        "list-x",
        "Clear logs",
        true,
        p,
        move |_| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ClearSystemLog));
        },
    ))
}
