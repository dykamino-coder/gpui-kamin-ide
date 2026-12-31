//! A row of the lists over the window: Quick Open, symbols, Find in Files and
//! the commands. The arrows and the pointer share one active row, whose ground
//! goes from row to row.

use gpui::prelude::*;
use gpui::{Div, SharedString, div, px};
use kamin_metrics as m;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::glide::Ground;
use crate::ui::popover::menu::{Menu, ROW_H, ROW_RADIUS};
use crate::ui::row_reveal::RowReveal;

/// Which row it is, in which list.
pub(crate) struct Place<'a> {
    pub(crate) list: Menu,
    pub(crate) index: usize,
    pub(crate) active: bool,
    pub(crate) reveal: &'a RowReveal,
}

/// The pointer moves the active row instead of tinting a second one.
pub(crate) fn pick_row(
    at: Place,
    id: &str,
    tx: &Sender<ShellEvent>,
    open: impl Fn(&Sender<ShellEvent>) + 'static,
) -> impl ParentElement + Styled + IntoElement {
    let (menu, index) = (at.list, at.index);
    let (list, p) = (menu.name, menu.p);
    let (over, press) = (tx.clone(), tx.clone());
    let id = format!("{list}-{id}");
    let ground = if at.active {
        Ground::Chosen(rgba(p.glass.fill))
    } else {
        Ground::Own
    };
    let row = div().id(SharedString::from(id.clone())).focus_ring(
        &id,
        ROW_RADIUS,
        rgba(p.accent_primary),
    );
    (menu.strip)
        .cell(row, id, ground)
        .when(at.active, |row| row.child(at.reveal.marker()))
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(11.0))
        .min_h(px(ROW_H))
        .px(px(10.0))
        .py(px(5.0))
        .rounded(px(ROW_RADIUS))
        .text_size(px(m::FS_LINE))
        .text_color(rgba(if at.active {
            p.glass.ink
        } else {
            p.glass.ink_2
        }))
        .cursor_pointer()
        .on_mouse_move(move |_, _, _| {
            let _ = over.try_send(ShellEvent::OverlayRowHover(list, index));
        })
        .on_press(move |_, _| open(&press))
}

/// The name of a found thing and, at the right edge, where it is.
pub(crate) fn name_and_place(name: String, place: String, menu: Menu) -> [Div; 2] {
    let name = div().flex_shrink_0().child(name);
    let place = div()
        .flex_1()
        .min_w(px(0.))
        .overflow_hidden()
        .text_ellipsis()
        .whitespace_nowrap()
        .text_size(px(m::FS_XS))
        .text_color(rgba(menu.p.glass.ink_3))
        .text_right()
        .child(place);
    [name, place]
}
