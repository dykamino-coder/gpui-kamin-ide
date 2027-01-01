//! The strip at the top of the window: the sidebar button, the session tabs,
//! layout, DevTools and the buttons of the window.

use gpui::prelude::*;
use gpui::{AnyElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::ui::card::{Bar, bar};

// Where the pointer was pressed. The window moves only after 4 px: a click in a
// maximized window must not restore it.
thread_local! {
    static DRAG_ARM: std::cell::Cell<Option<(f32, f32)>> = const { std::cell::Cell::new(None) };
}
use crate::probe::registry::probe_area;

// At the smallest size keep the sidebar toggle, overflow and all three
// native buttons. Allow for the island gap, inset and device rounding.
const CAPTION: f32 = 3.0 * super::titlebar_buttons::CONTROL_W + 6.0;
const MIN_STRIP: f32 = CAPTION + m::ICON_BUTTON_TITLEBAR + 56.0 + 4.0 * m::SPACE_2 + 6.0;

pub(crate) fn sidebar_width(viewport: f32, requested: f32) -> f32 {
    requested.min((viewport - m::LEFT_RAIL_WIDTH - MIN_STRIP).max(m::SIDEBAR_MIN_WIDTH))
}

#[derive(Clone, Copy)]
pub(crate) struct Room(f32);

impl Room {
    pub(crate) fn new(viewport: f32, sidebar: Option<f32>) -> Self {
        Self(viewport - m::LEFT_RAIL_WIDTH - sidebar.map_or(0.0, |w| sidebar_width(viewport, w)))
    }

    pub(super) fn tools(self) -> bool {
        self.0 >= MIN_STRIP + 3.0 * m::ICON_BUTTON_TITLEBAR
    }

    pub(crate) fn full(self) -> bool {
        self.0 >= MIN_STRIP + 7.0 * m::ICON_BUTTON_TITLEBAR
    }

    pub(super) fn zen_labels(self) -> bool {
        self.0 >= MIN_STRIP + 13.0 * m::ICON_BUTTON_TITLEBAR
    }
}

pub struct TitlebarState {
    pub(crate) room: Room,
    pub(crate) named_tools: bool,
    /// The choice of the person.
    pub sidebar_visible: bool,
    /// Something stands at the left now: the sidebar or the menu of Customize.
    pub sidebar_shown: bool,
    pub layout_popover_open: bool,
    pub style_open: bool,
    /// The chats stand where the panels are otherwise.
    pub zen: bool,
    /// Or are on their way there.
    pub zen_wanted: bool,
    pub zen_console: bool,
    pub switch_width: f32,
    pub tx: smol::channel::Sender<crate::host_link::ShellEvent>,
}

/// Makes the free places of `el` move the window; a double click maximizes it.
/// Buttons inside keep their clicks by `occlude`.
///
/// `window_control_area(Drag)` cannot do this: Windows then takes the mouse
/// release, and clicks and drags of the tabs never end.
pub(crate) fn moves_window(el: gpui::Stateful<gpui::Div>) -> gpui::Stateful<gpui::Div> {
    el.on_mouse_down(gpui::MouseButton::Left, |e: &gpui::MouseDownEvent, _, _| {
        if e.click_count >= 2 {
            crate::overlay::toggle_main_maximize();
        } else {
            DRAG_ARM.with(|a| a.set(Some((f32::from(e.position.x), f32::from(e.position.y)))));
        }
    })
    .on_mouse_up(gpui::MouseButton::Left, |_, _, _| {
        DRAG_ARM.with(|a| a.set(None));
    })
    .on_mouse_move(|e: &gpui::MouseMoveEvent, _, _| {
        if e.pressed_button != Some(gpui::MouseButton::Left) {
            return;
        }
        if let Some((sx, sy)) = DRAG_ARM.with(std::cell::Cell::get) {
            let dx = f32::from(e.position.x) - sx;
            let dy = f32::from(e.position.y) - sy;
            if dx * dx + dy * dy >= 16.0 {
                DRAG_ARM.with(|a| a.set(None));
                // `start_window_move` of gpui does nothing on Windows
                crate::overlay::start_native_window_drag();
            }
        }
    })
}

pub fn titlebar(
    p: &'static Palette,
    state: TitlebarState,
    // `None` while no session is open: neither tabs nor "+"
    tabs: Option<AnyElement>,
    window: &Window,
) -> impl IntoElement {
    moves_window(div().id("titlebar"))
        .relative()
        .flex_shrink_0()
        .h(px(m::TITLEBAR_HEIGHT))
        .ml(px(if state.zen { 0.0 } else { m::gap() }))
        .pl(px(10.0))
        .pr(px(m::SPACE_2))
        .flex()
        .items_center()
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_muted))
        .child(bar(p, if state.zen { Bar::Across } else { Bar::Top }))
        .child(probe_area("titlebar"))
        .child(crate::ui::tabs::chip_style::TABS.ground())
        .child(crate::ui::titlebar_content::left_cluster(p, &state))
        // Keep the fractional width of the folding switch out of the layout
        // of the caption buttons, including at fractional display scales.
        .child(
            div()
                .flex()
                .flex_1()
                .min_w(px(0.0))
                .h_full()
                .items_center()
                .child(crate::ui::titlebar_content::tabs_slot(p, &state, tabs))
                .when(state.switch_width > 0.0, |row| {
                    row.child(crate::ui::zen_button::switch(&state, p))
                }),
        )
        .child(crate::ui::tabs::chip_style::TABS.layer())
        .child(crate::ui::titlebar_right::right_cluster(p, &state, window))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_large_saved_sidebar_at_maximum_zoom_still_leaves_room_for_the_caption() {
        for percent in 85..=150 {
            let viewport = 800.0 * 100.0 / percent as f32;
            let room = Room::new(viewport, Some(800.0));
            assert!(room.0 >= MIN_STRIP - 0.01);
            assert!(!room.tools());
            assert!(Room::new(viewport, None).tools());
        }
        assert_eq!(sidebar_width(1600.0, 300.0), 300.0);
    }
}
