//! Тулбар терминала: табы шеллов слева, «+» справа → дропдаун профилей.
//! Star-default: звезда справа в строке профиля (persist defaultShellId);
//! новые табы «+»-кнопкой без выбора — им.

use crate::events::TermEvent;
use crate::ui::terminal_tab_controls::{TAB_W, scroll_btn};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::host_link::ShellEvent;
use crate::term::TermSession;
use crate::ui::pane::{self, BUTTON, Face};

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn term_toolbar(
    // The terminal has its panel for itself: the tabs stand in its head
    alone: bool,
    terminals: &[TermSession],
    active: usize,
    menu_open: bool,
    default_shell: Option<&str>,
    // Горизонтальный скролл полосы табов (`.tabs { overflow-x: auto }`)
    tab_scroll: &gpui::ScrollHandle,
    reveal: bool,
    panel_w: f32,
    p: &'static Palette,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    // `.tabs { overflow-x: auto }` — полоса СКРОЛЛИТСЯ, все табы живут в
    // дереве; шевроны включаются по факту переполнения
    let content_w = terminals.len() as f32 * TAB_W;
    let overflow = content_w > (panel_w - 60.0).max(0.0);
    let mut tabs = tab_strip(tab_scroll, active, reveal);
    for (i, t) in terminals.iter().enumerate() {
        tabs = crate::ui::term_tab::term_tab(tabs, i, t, active, tx, p);
    }

    // «+» с дропдауном профилей (PowerShell / cmd / Git Bash)
    let look = if menu_open { Face::On } else { Face::Plain };
    let mut add = div()
        .id("term-add")
        .relative()
        .flex_shrink_0()
        .child(crate::probe::registry::probe_area("term-add-btn"))
        .child(
            pane::face("term-add-btn", "plus", BUTTON, look, p)
                .tooltip(crate::ui::tooltip::tooltip("New terminal"))
                .on_mouse_down(gpui::MouseButton::Left, {
                    let tx = tx.clone();
                    move |_, _, cx| {
                        cx.stop_propagation();
                        let _ = tx.try_send(ShellEvent::Term(TermEvent::ToggleTermMenu));
                    }
                }),
        );
    if menu_open {
        let menu = crate::ui::term_shell_menu::shell_menu(default_shell, tx);
        add = add.child(crate::ui::overlay_cover::window_overlay(menu, 60));
    }

    let bar = if alone {
        pane::tab_head(p)
    } else {
        pane::row()
    };
    let mut bar = bar
        .relative()
        .child(crate::probe::registry::probe_area("term-toolbar"));
    // `canLeft = scrollLeft > 1`, `canRight = scrollLeft + clientWidth <
    // scrollWidth − 1` (`TerminalToolbar.tsx:46-47`) — по РЕАЛЬНОМУ скроллу,
    // а не по индексу окна
    let scrolled = -f32::from(tab_scroll.offset().x);
    let max_scroll = f32::from(tab_scroll.max_offset().x);
    if overflow {
        bar = bar.child(scroll_btn(
            "term-tabs-left",
            "chevron-left",
            scrolled > 1.0,
            -1,
            p,
            tx,
        ));
    }
    bar = bar.child(pane::tabs(crate::ui::term_tab::strip(), tabs));
    if overflow {
        bar = bar.child(scroll_btn(
            "term-tabs-right",
            "chevron-right",
            scrolled < max_scroll - 1.0,
            1,
            p,
            tx,
        ));
    }
    bar.child(add).into_any_element()
}

pub(crate) fn tab_strip(
    tab_scroll: &gpui::ScrollHandle,
    active: usize,
    reveal: bool,
) -> gpui::Stateful<gpui::Div> {
    crate::ui::editor::tab_chrome::reveal_tab(tab_scroll, active, reveal)
        .id("term-tabs")
        .flex()
        .items_center()
        .gap(px(pane::TAB_GAP))
        .flex_1()
        .min_w(px(0.))
        // `scrollbar-width: none` — полоса без видимого ползунка
        .overflow_x_scroll()
        .track_scroll(tab_scroll)
}
