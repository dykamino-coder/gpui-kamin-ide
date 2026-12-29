//! Кнопка «N ▾» и поповер скрытых табов редактора.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::editor::tab_name::base_name;
use crate::ui::focus_ring::FocusRing;
use crate::ui::popover::menu::Menu;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, px};
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn overflow(
    bar: gpui::Div,
    strip: gpui::Stateful<gpui::Div>,
    fit_all: bool,
    scroll: &gpui::ScrollHandle,
    tabs: &[(String, bool, bool)],
    active: Option<usize>,
    overflow_open: bool,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let grounds = crate::ui::pane::tab_strip("file-tabs");
    let mut bar = bar.relative().child(grounds.ground());
    // «N ▾» + deferred-поповер скрытых табов (паттерн overflow чипов)
    let strip = gpui::div()
        .relative()
        .flex()
        .items_center()
        .flex_1()
        .min_w(gpui::px(0.))
        .child(strip);
    bar = bar.child(strip.children(super::tab_chrome::fades(scroll, p)));
    if !fit_all {
        let mut btn = super::tab_overflow_chrome::button("ftabs-overflow".into(), p)
            .focus_ring("ftabs-overflow", 4.0, rgba(p.accent_primary))
            .tooltip(crate::ui::tooltip::tooltip("More open files"))
            .on_press({
                let tx = tx.clone();
                move |_, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow));
                }
            });
        if overflow_open {
            let list = Menu::new("file-tabs-overflow-menu");
            let rows = tabs.iter().enumerate().map(|(i, (path, dirty, pinned))| {
                let (name, tx, path) = (base_name(path), tx.clone(), path.clone());
                let id = SharedString::from(format!("ftov-{i}"));
                let mut row = super::tab_overflow_chrome::item(list, id, &name, active == Some(i))
                    .face(crate::icon_theme::file_img(&name, list.p).size(px(16.0)));
                if *pinned {
                    row = row.tail(crate::ui::pane::pinned(list.p));
                }
                if *dirty {
                    row = row.tail(crate::ui::pane::unsaved(list.p));
                }
                row.press_with(
                    move |_, _| {
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::SelectEditorTab(i)));
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow));
                    },
                    |row| row.tooltip(crate::ui::tooltip::tooltip(path)),
                )
            });
            let menu = super::tab_overflow_chrome::menu(list, "ftabs-overflow", rows);
            btn = btn.child(crate::ui::overlay_cover::window_overlay(menu, 60));
        }
        bar = bar.child(btn);
    }
    bar.child(grounds.layer()).into_any_element()
}
