//! The page Design: the colours, sizes and parts the program is made of, drawn
//! with the theme that is on.

use crate::ui::design::layout::section;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::host_link::ShellEvent;
use crate::ui::design_samples::DesignState;
use smol::channel::Sender;

pub(crate) const MONO: &str = "JetBrains Mono";

/// Тело Design-панели.
pub fn design_panel(
    design: &DesignState,
    design_input: Option<&gpui::Entity<gpui_component::input::InputState>>,
    design_input_focused: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    use crate::ui::design::catalog::{header, matches};
    let mut cards = Vec::new();
    if design.group == "Tokens" || !design.query.is_empty() {
        let (colors, typo, spacing, radius, shadows) =
            crate::ui::design::tokens_page::token_sections(p);
        let groups = [
            (
                "Colors",
                "Active palette, text, backgrounds, borders and accents.",
                colors,
            ),
            ("Typography", "Font families and the five text sizes.", typo),
            ("Spacing", "Distances between controls.", spacing),
            (
                "Radius",
                "Corners for badges, controls, cards and panels.",
                radius,
            ),
            ("Shadows", "Elevation above the window.", shadows),
        ];
        for (title, hint, body) in groups {
            if matches(design, "Tokens", title, hint) {
                cards.push(section(title, hint, body, p));
            }
        }
    }
    if design.group != "Tokens" || !design.query.is_empty() {
        cards.extend(crate::ui::design::components::components_section(
            design,
            design_input,
            design_input_focused,
            tx,
            p,
        ));
    }
    let empty = cards.is_empty();
    div()
        .id("design-panel")
        .relative()
        .child(crate::probe::registry::probe_area("design-panel"))
        .flex()
        .flex_col()
        .w_full()
        .min_w(px(0.0))
        .gap(px(m::SPACE_5))
        .pb(px(m::SPACE_6))
        .child(header(design, tx, p))
        .when(empty, |el| {
            el.child(
                div()
                    .text_color(crate::colors::rgba(p.text_muted))
                    .child("No matches. Try a shorter name."),
            )
        })
        .children(cards)
        .into_any_element()
}
