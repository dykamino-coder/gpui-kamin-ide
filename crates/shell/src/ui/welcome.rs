//! The first page: no session is open. The mark, the name, what the program is,
//! two ways to begin.

use gpui::prelude::*;
use gpui::{AnyElement, App, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::host_link;
use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use crate::ui::icon::{mark, ui_icon};

const LOGO: f32 = 72.0;
const TITLE: f32 = 26.0;

/// The words keep their own width: a row that is too narrow wraps between
/// them, not inside them.
fn feature(icon: &'static str, label: &'static str, p: &Palette) -> AnyElement {
    div()
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(m::SPACE_2))
        .text_size(px(m::FS_LINE))
        .text_color(rgba(p.text_muted))
        .child(ui_icon(icon, 15.0).text_color(rgba(p.text_muted)))
        .child(label)
        .into_any_element()
}

/// `on_folder` opens the folder picker of the system.
pub fn welcome(
    version: &str,
    on_folder: impl Fn(&mut Window, &mut App) + 'static,
    p: &Palette,
) -> AnyElement {
    let row = || div().flex().w_full().flex_wrap().justify_center();
    div()
        .id("welcome")
        .relative()
        .child(crate::probe::registry::probe_area("welcome"))
        .size_full()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .p(px(m::SPACE_6))
        .text_center()
        // A low window scrolls the page instead of cutting it.
        .overflow_y_scroll()
        .child(mark(LOGO))
        .child(
            div()
                .mt(px(m::SPACE_5))
                .text_size(px(TITLE))
                .letter_spacing(px(TITLE * -0.024))
                .line_height(px(TITLE * 1.2))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgba(p.text_primary))
                .child("KaminADE"),
        )
        .child(
            div()
                .mt(px(m::SPACE_2))
                .max_w(px(460.0))
                .text_size(px(m::FS_MD))
                .line_height(px(m::FS_MD * 1.55))
                .text_color(rgba(p.text_secondary))
                .child(
                    "Run Claude, ChatGPT and Antigravity over your projects, with your files, \
                     terminal and tools in one place.",
                ),
        )
        .child(
            row()
                .mt(px(m::SPACE_6))
                .gap(px(m::SPACE_2))
                .child(
                    ds_btn(DsBtn::Primary, "welcome-folder", "", p)
                        .gap(px(m::SPACE_2))
                        .child(ui_icon("folder-open", 15.0).text_color(rgba(p.pill_ink)))
                        .child("New session in folder…")
                        .on_press(on_folder),
                )
                .child(
                    ds_btn(DsBtn::Secondary, "welcome-empty", "", p)
                        .gap(px(m::SPACE_2))
                        .child(ui_icon("plus", 15.0).text_color(rgba(p.text_primary)))
                        .child("Empty session")
                        .on_press(|_, _| {
                            host_link::send_rpc("kamin:sessions:newNoFolderSession", vec![]);
                        }),
                ),
        )
        .child(
            row()
                .mt(px(m::SPACE_7))
                .gap_x(px(m::SPACE_5))
                .gap_y(px(m::SPACE_2))
                .child(feature("message-square", "Chat with agents", p))
                .child(feature("folder-tree", "Files and editor", p))
                .child(feature("square-terminal", "Terminal", p)),
        )
        .child(
            div()
                .mt(px(m::SPACE_4))
                .text_size(px(m::FS_XS))
                .font(crate::ui::typo::tnum(gpui::FontWeight::NORMAL))
                .text_color(rgba(p.text_muted))
                .child(format!("Version {version}")),
        )
        .into_any_element()
}
