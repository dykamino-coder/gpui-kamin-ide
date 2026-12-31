//! The button and the list of the tabs of an editor that did not fit.
use crate::ui::pane;
use crate::ui::popover::item::Item;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::popover::sheet::Sheet;
use gpui::{AnyElement, SharedString, prelude::*};
use kamin_theme::Palette;

pub(crate) fn button(id: SharedString, p: &Palette) -> gpui::Stateful<gpui::Div> {
    let probe = crate::probe::registry::probe_area(id.to_string());
    let face = pane::face(
        id.clone(),
        "chevron-down",
        pane::BUTTON,
        pane::Face::InStrip,
        p,
    );
    pane::tab_strip("file-tabs")
        .cell(
            face,
            id,
            crate::ui::motion::glide::Ground::Hover(crate::colors::rgba(p.raise)),
        )
        .relative()
        .child(probe)
}

/// The list under its button `trigger`; it names every open tab, not only the
/// hidden ones.
pub(crate) fn menu(list: Menu, trigger: &str, rows: impl IntoIterator<Item = AnyElement>) -> Sheet {
    let place = Place::below(trigger, [0.0, 0.0, 24.0, 24.0]);
    list.sheet(place, 260.0, rows)
}

/// The tab in front is checked.
pub(crate) fn item(list: Menu, id: SharedString, title: &str, active: bool) -> Item {
    list.item(id, title.to_string()).checked(active)
}
