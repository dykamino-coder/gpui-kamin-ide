//! A setting that is on or off.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::ds::switch::Switch;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// A line of words is not longer than this.
const PAGE_W: f32 = 740.0;

#[allow(clippy::too_many_arguments)] // Each is what the row shows or sends.
/// A setting: its name, what it does, and its switch.
pub(crate) fn pref_row(
    id: &'static str,
    key: &'static str,
    label: &'static str,
    desc: &'static str,
    value: bool,
    loaded: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tx = tx.clone();
    let row = div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_4))
        .max_w(px(PAGE_W))
        .py(px(6.0))
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w(px(0.))
                .gap(px(2.0))
                .child(
                    div()
                        .text_size(px(m::FS_LINE))
                        .text_color(rgba(p.text_primary))
                        .child(label),
                )
                .child(
                    div()
                        .text_size(px(m::FS_XS))
                        .line_height(px(m::FS_XS * 1.5))
                        .text_color(rgba(p.text_muted))
                        .child(desc),
                ),
        );
    Switch {
        id,
        on: value,
        disabled: !loaded,
    }
    .setting(row, p, move |_, _| {
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::SetPref(key, !value)));
    })
}
