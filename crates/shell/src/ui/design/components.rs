//! Секция Components дизайн-панели: кнопки, списки, меню, тосты, плейсхолдеры.

use gpui::Entity;
use gpui_component::input::InputState;

use crate::colors::rgba;
use crate::colors::tint;
use crate::host_link::ShellEvent;
use crate::ui::design::layout::{block, block_hint};
use crate::ui::design::samples_chrome::{
    sample_panel_icons, sample_section_header, sample_status_items,
};
use crate::ui::design::samples_input::{sample_input, sample_list_item};
use crate::ui::design::samples_nav::{sample_icon_column, sample_tab_strip, sample_tree};
use crate::ui::design_panel::MONO;
use crate::ui::design_samples::{self as ds, DesignState};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::{Color, Palette};
use smol::channel::Sender;

pub(crate) fn components_section(
    design: &DesignState,
    design_input: Option<&Entity<InputState>>,
    design_input_focused: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    // ── Components: кнопки — общий рецепт в design_samples::ds_btn
    // .chip / .chipMuted / .chipDanger: pad 1×8, r-xs, тон 14% + рамка 30%
    let chip = |label: &'static str, c: Color| {
        div()
            .flex()
            .items_center()
            .gap(px(4.0))
            .px(px(m::SPACE_2))
            .py(px(1.0))
            .rounded(px(m::RADIUS_XS))
            .text_size(px(m::FS_XS))
            .bg(tint(rgba(c), 0.14))
            .text_color(rgba(c))
            .border_1()
            .border_color(tint(rgba(c), 0.3))
            .child(label)
    };
    let inline_bits = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(chip("active", p.accent_green))
        // `.chipMuted` — 12% фон / 25% бордер (у остальных 14/30)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.0))
                .px(px(m::SPACE_2))
                .py(px(1.0))
                .rounded(px(m::RADIUS_XS))
                .text_size(px(m::FS_XS))
                .bg(tint(rgba(p.text_muted), 0.12))
                .text_color(rgba(p.text_muted))
                .border_1()
                .border_color(tint(rgba(p.text_muted), 0.25))
                .child("idle"),
        )
        .child(chip("error", p.accent_red))
        .child(
            // .kbd
            div()
                .font_family(MONO)
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_secondary))
                .bg(rgba(p.raise))
                .px(px(6.0))
                .py(px(2.0))
                .rounded(px(6.0))
                .child("Ctrl+Shift+P"),
        )
        .child(
            // .codeInline
            div()
                .font_family(MONO)
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.accent_primary))
                .bg(tint(rgba(p.accent_primary), 0.10))
                .px(px(6.0))
                .py(px(1.0))
                .rounded(px(m::RADIUS_XS))
                .child("npm run check"),
        )
        .child(
            // .badge: min-w 18 h 18 r9 accent-red / bg-primary 600
            div()
                .min_w(px(18.0))
                .h(px(18.0))
                .px(px(6.0))
                .rounded(px(9.0))
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(m::FS_XS))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .bg(rgba(p.accent_red))
                .text_color(rgba(p.bg_primary))
                .child("3"),
        );
    // `.compStack` — gap space-4 между блоками семплов.
    // Порядок блоков — ровно как в оригинале: ComponentSamples()
    // (Buttons…Tooltip) затем ExtraSamples() (Tabs…Placeholders).
    let components = div()
            .flex()
            .flex_col()
            .gap(px(m::SPACE_4))
            .child(block("Buttons", ds::sample_buttons(p), p))
            .child(block(
                "Rows of a list, one of them chosen",
                sample_list_item(p),
                p,
            ))
            .child(block("Input", sample_input(design_input, design_input_focused, p), p))
            .child(block(
                "Dropdown menu",
                ds::sample_dropdown(design.dropdown_open, &design.picked, tx, p),
                p,
            ))
            .child(block(
                "Tree",
                sample_tree(design, tx, p),
                p,
            ))
            .child(block(
                "Chips, keys, code, a count",
                inline_bits.into_any_element(),
                p,
            ))
            .child(block("Notes in the window", ds::sample_toast_triggers(tx, p), p))
            .child(block("Modals", ds::sample_modal_triggers(tx, p), p))
            .child(block_hint(
                "Notes outside of the window",
                Some("They come when another program is in front. A line at the bottom shows the time left; it stands while the pointer is on the note."),
                ds::sample_external_toast_triggers(tx, p),
                p,
            ))
            .child(block("Tooltip", ds::sample_tooltip(p), p))
            .child(block_hint(
                "Tabs",
                Some("The tabs of a panel: the one shown is raised."),
                sample_tab_strip(design, tx, p),
                p,
            ))
            .child(block_hint(
                "Rail",
                Some("The rail of tools, with the button that adds one at its end."),
                sample_icon_column(design, tx, p),
                p,
            ))
            .child(block_hint(
                "Menu of switches",
                Some("A press changes a row and the menu stays. A press beside it or Esc closes it."),
                ds::sample_checkbox_dropdown(design.checks, tx),
                p,
            ))
            .child(block_hint(
                "Context menu",
                Some("What a right click opens."),
                ds::sample_context_menu(p),
                p,
            ))
            .child(block_hint(
                "Section header",
                Some("The name of a group in the sidebar."),
                sample_section_header(p),
                p,
            ))
            .child(block("Status-bar items", sample_status_items(p), p))
            .child(block_hint(
                "Icons of places",
                Some("A window with one of its places filled: the layout menu and empty panels use them."),
                sample_panel_icons(p),
                p,
            ))
            .child(block_hint(
                "Empty panels",
                Some("What a panel shows while it has no tool, or the tool is not ready."),
                ds::sample_placeholders(p),
                p,
            ));
    components.into_any_element()
}
