//! What the shown output channel says.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::output_log::OutputChannels;
use crate::ui::logs::parts::{filter_input, matches, tool_btn};
use gpui::prelude::*;
use gpui::{Entity, SharedString, div, px};
use gpui_component::input::InputState;
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The panel shows the end of a channel; the copy button gives all of it.
const MAX_LINES: usize = 400;

pub(crate) fn channel_body(
    output: &OutputChannels,
    filter: Option<(&Entity<InputState>, String)>,
    filter_focused: bool,
    scroll: &gpui::ScrollHandle,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Div {
    let active = output.active_channel();
    let mut right = div().flex().flex_col().flex_1().min_w(px(0.)).min_h(px(0.));
    if let Some(c) = active {
        let tx_clear = tx.clone();
        let key = c.key.clone();
        let has_buffer = !c.buffer.is_empty();
        let copy_text = c.buffer.clone();
        right = right.child(
            div()
                .flex()
                .items_center()
                .gap(px(m::SPACE_2))
                .flex_shrink_0()
                .pb(px(m::SPACE_2))
                .when_some(filter.as_ref(), |d, (inp, _)| {
                    d.child(filter_input(inp, filter_focused, p))
                })
                .child(tool_btn(
                    "log-copy",
                    "copy",
                    "Copy entire buffer",
                    has_buffer,
                    p,
                    move |cx| {
                        cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                            copy_text.to_string(),
                        ));
                    },
                ))
                .child(tool_btn(
                    "log-clear",
                    "list-x",
                    "Clear channel",
                    has_buffer,
                    p,
                    move |_| {
                        let _ = tx_clear
                            .try_send(ShellEvent::Cz(CzEvent::ClearOutputChannel(key.clone())));
                    },
                )),
        );
        let mut body = div()
            .id("log-buffer")
            .flex()
            .flex_col()
            .flex_1()
            .min_h(px(0.))
            .overflow_y_scrollbar_with(scroll)
            .p(px(m::SPACE_4))
            .rounded(px(m::RADIUS_MD))
            .bg(rgba(p.bg_sidebar))
            .border_1()
            .border_color(rgba(p.line))
            .font_family(crate::ui::design_panel::MONO)
            .text_size(px(m::FS_XS))
            .line_height(px(m::FS_XS * 1.5))
            .text_color(rgba(p.text_primary));
        let ftext = filter.as_ref().map(|(_, f)| f.as_str()).unwrap_or("");
        // From the end: a frame does not read the whole buffer for its last lines.
        let mut lines: Vec<&str> = (c.buffer.lines().rev())
            .filter(|line| matches(line, ftext))
            .take(MAX_LINES)
            .collect();
        lines.reverse();
        for line in lines {
            // A long line wraps.
            body = body.child(div().w_full().child(SharedString::from(line.to_string())));
        }
        // Who reads the end keeps seeing the end.
        const SCROLL_BOTTOM_SLACK_PX: f32 = 6.0;
        let off = f32::from(scroll.offset().y);
        let max = f32::from(scroll.max_offset().y);
        if max - (-off) <= SCROLL_BOTTOM_SLACK_PX {
            scroll.scroll_to_bottom();
        }
        right = right.child(body);
    }
    right
}
