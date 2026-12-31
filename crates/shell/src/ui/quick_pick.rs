//! The question of an extension with answers to choose from: a title, a field
//! that filters them, the answers. One is chosen by a press, several by their
//! boxes and OK. Escape and a click beside it answer with nothing.

pub use crate::ui::qp_state::QuickPickState;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::picker_frame::{self, Picker};
use crate::ui::popover::menu::{self, Menu};
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, Pixels, div, px};
use gpui_component::input::InputState;
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// `view` draws the layer the question is in; `filter` is the text of the field.
#[allow(clippy::too_many_arguments)]
pub fn quick_pick<V: Render>(
    view: Entity<V>,
    st: &QuickPickState,
    input: Option<&Entity<InputState>>,
    filter: &str,
    reveal: &RowReveal,
    vh: f32,
    scale: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    if reveal.take() {
        st.show_active(filter);
    }
    let title = (st.title.as_ref()).map(|title| menu::head(title.clone(), p).into_any_element());
    let prompt = (st.prompt.as_ref()).map(|prompt| {
        div()
            .flex_shrink_0()
            .px(px(m::SPACE_4))
            .pt(px(10.0))
            .text_size(px(m::FS_XS))
            .child(prompt.clone())
            .into_any_element()
    });
    let actions = (st.can_pick_many)
        .then(|| crate::ui::qp_actions::actions(st, st.req_id, tx, p).into_any_element());
    let parts = [
        title,
        input.map(|input| picker_frame::field(input, p)),
        prompt,
        Some(answers(view, st, filter, vh, scale, tx)),
        actions,
    ];
    Picker {
        name: "quick-pick",
        width: picker_frame::WIDTH,
        close: ShellEvent::QuickPickResolve(st.req_id, None),
        beside: !st.ignore_focus_out,
        accept: Vec::new(),
        tx,
        p,
    }
    .around(parts.into_iter().flatten())
}

fn answers<V: Render>(
    view: Entity<V>,
    st: &QuickPickState,
    filter: &str,
    vh: f32,
    scale: f32,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let menu = Menu::new("qp");
    let shown = st.shown(filter);
    // A list with headings is not empty (`QuickPickModal.tsx:91`).
    if shown.rows.is_empty() {
        let text = menu.nothing("No matching items");
        return div().p(px(menu::PAD)).child(text).into_any_element();
    }
    let rows = crate::ui::qp_row::QpRows::new(menu, st, filter, tx);
    let content = shown.heights.iter().map(|row| row.height).sum::<Pixels>();
    // Whole pixels of the screen: less than one missing would show a scrollbar.
    let content = (content * scale).ceil() / scale;
    let list = gpui_component::v_virtual_list(
        view,
        "qp-list",
        shown.heights.clone(),
        move |_, range, _, _| range.map(|row| rows.row(row)).collect(),
    )
    .h(content)
    .min_h(px(0.))
    .track_scroll(&st.scroll);
    let list = div()
        .relative()
        .flex()
        .flex_col()
        .min_h(px(0.))
        .p(px(menu::PAD))
        .max_h(px(picker_frame::list_height(vh)))
        .child(list)
        .vertical_scrollbar(&st.scroll);
    (menu.strip.around(list))
        .min_h(px(0.))
        .flex()
        .flex_col()
        .text_color(rgba(menu.p.glass.ink_2))
        .into_any_element()
}

#[cfg(test)]
#[path = "quick_pick_tests.rs"]
mod tests;
