//! A row of the lists over the window: Quick Open, symbols, Find in Files and
//! the commands. The arrows and the pointer share one active row.

use gpui::prelude::*;
use gpui::{Div, Rgba, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::row_reveal::RowReveal;

/// Which row it is, in which list.
pub(crate) struct Place<'a> {
    pub(crate) list: &'static str,
    pub(crate) index: usize,
    pub(crate) active: bool,
    pub(crate) reveal: &'a RowReveal,
}

/// The pointer moves the active row instead of tinting a second one.
pub(crate) fn pick_row(
    at: Place,
    id: &str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
    open: impl Fn(&Sender<ShellEvent>) + 'static,
) -> impl ParentElement + Styled + IntoElement {
    let (list, index) = (at.list, at.index);
    let (over, press) = (tx.clone(), tx.clone());
    let id = format!("{list}-{id}");
    div()
        .id(SharedString::from(id.clone()))
        .focus_ring(&id, m::RADIUS_XS, rgba(p.accent_primary))
        .relative()
        .when(at.active, |row| row.child(at.reveal.marker()))
        .flex()
        .px(px(14.0))
        .py(px(6.0))
        .cursor_pointer()
        .on_mouse_move(move |_, _, _| {
            let _ = over.try_send(ShellEvent::OverlayRowHover(list, index));
        })
        .on_press(move |_, _| open(&press))
}

/// The name of a found thing and, at the right edge, where it is.
pub(crate) fn name_and_place(name: String, place: String, colors: [Rgba; 2]) -> [Div; 2] {
    let name = div()
        .flex_shrink_0()
        .text_size(px(m::FS_SM))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(colors[0])
        .child(name);
    let place = div()
        .flex_1()
        .min_w(px(0.))
        .overflow_hidden()
        .text_ellipsis()
        .whitespace_nowrap()
        .text_size(px(m::FS_XS))
        .text_color(colors[1])
        .text_right()
        .child(place);
    [name, place]
}
