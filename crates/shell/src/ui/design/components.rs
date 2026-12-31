//! Секция Components дизайн-панели: кнопки, списки, меню, тосты, плейсхолдеры.

use gpui::Entity;
use gpui_component::input::InputState;

use super::catalog::{matches, play};
use crate::host_link::ShellEvent;
use crate::ui::design::layout::block_hint;
use crate::ui::design::samples_chrome::{
    sample_panel_icons, sample_section_header, sample_status_items,
};
use crate::ui::design::samples_input::{sample_input, sample_list_item};
use crate::ui::design::samples_nav::{sample_icon_column, sample_tab_strip, sample_tree};
use crate::ui::design_samples::{self as ds, DesignState};
use gpui::AnyElement;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn components_section(
    design: &DesignState,
    design_input: Option<&Entity<InputState>>,
    design_input_focused: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Vec<AnyElement> {
    let mut entries = Vec::new();
    macro_rules! example {
        ($group:literal, $label:literal, $hint:literal, $body:expr) => {
            if matches(design, $group, $label, $hint) {
                entries.push(block_hint($label, Some($hint), $body, p));
            }
        };
    }
    example!(
        "Controls",
        "Buttons",
        "Primary, secondary, destructive and quiet. Press changes the surface immediately to acknowledge input.",
        ds::sample_buttons(p)
    );
    example!(
        "Controls",
        "Text field",
        "Type or select text. Focus and caret follow keyboard input immediately.",
        sample_input(design_input, design_input_focused, p)
    );
    example!(
        "Controls",
        "Dropdown",
        "Pick a theme name. Closing returns focus immediately.",
        ds::sample_dropdown(design.dropdown_open, &design.picked, tx, p)
    );
    example!(
        "Controls",
        "Menu of switches",
        "Toggle several options without closing the menu.",
        ds::sample_checkbox_dropdown(design.checks, tx)
    );
    example!(
        "Controls",
        "Segmented switch",
        "Hover and selection have separate springs. The text brightens as the highlight arrives.",
        play(design, tx, p)
    );
    example!(
        "Navigation",
        "Rows",
        "Hover and select a row. Disabled items are outside the pointer track.",
        sample_list_item(design, tx, p)
    );
    example!(
        "Navigation",
        "Tree",
        "Expand folders and choose files. A turn shows which branches are open.",
        sample_tree(design, tx, p)
    );
    example!(
        "Navigation",
        "Tabs",
        "Change tools without leaving the panel. The selection moves independently of the pointer.",
        sample_tab_strip(design, tx, p)
    );
    example!(
        "Navigation",
        "Rail",
        "Select a tool. The last item belongs to the same pointer track.",
        sample_icon_column(design, tx, p)
    );
    example!(
        "Navigation",
        "Section header",
        "Names a group in the sidebar. Static until the group changes.",
        sample_section_header(p)
    );
    example!(
        "Navigation",
        "Status bar",
        "Hover between indicators. Press the extension count to see a sample notification.",
        sample_status_items(tx, p)
    );
    example!(
        "Feedback",
        "Notifications",
        "Show a message in this window. Dismissal is immediate.",
        ds::sample_toast_triggers(tx, p)
    );
    example!(
        "Feedback",
        "System notifications",
        "Show a message outside the window. Hover pauses the countdown.",
        ds::sample_external_toast_triggers(tx, p)
    );
    example!(
        "Feedback",
        "Dialogs",
        "Try a prompt or confirmation. Opening uses the window transition, closing is immediate.",
        ds::sample_modal_triggers(tx, p)
    );
    example!(
        "Feedback",
        "Tooltip",
        "Hover to see a label. Large surfaces appear immediately on software rendering.",
        ds::sample_tooltip(p)
    );
    example!(
        "Feedback",
        "Context menu",
        "Secondary actions keep a separate pointer track inside their menu.",
        ds::sample_context_menu(p)
    );
    example!(
        "Feedback",
        "Panel positions",
        "Static symbols for the available places in the window.",
        sample_panel_icons(p)
    );
    example!(
        "Feedback",
        "Empty panels",
        "Shown until a tool or its content is available. No polling animation.",
        ds::sample_placeholders(p)
    );
    if matches(
        design,
        "Controls",
        "Chips, keys, code and counts",
        "Static labels",
    ) {
        entries.push(block_hint(
            "Chips, keys, code and counts",
            Some("Static labels for state, shortcuts and numbers."),
            super::inline::inline_bits(p),
            p,
        ));
    }
    if matches(
        design,
        "Motion",
        "Spring and timing",
        "hover selected row actions layout islands",
    ) {
        if design.query.is_empty() {
            entries.push(super::showcase::gallery(design, tx, p));
        } else {
            entries.push(super::showcase::layout(design, tx, p));
        }
    }
    if let Some(results) = super::results::references(design, tx, p) {
        entries.push(results);
    }
    if let Some(index) = super::directory::directory(design, tx, p) {
        entries.push(index);
    }
    entries
}
