//! The sets of file icons.

use super::cards::names;
use super::{PAD, Pen, View, chosen_line};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::icon_theme::{path_img, sample_imgs};
use crate::theme::catalog::IconPack;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};

const RADIUS: f32 = 11.0;
const ICON: f32 = 16.0;

pub(super) fn packs(view: &View, pen: Pen) -> impl IntoElement {
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .grid()
        .grid_cols(2)
        .gap(px(10.0))
        .children(view.packs.iter().map(|pack| card(pack, view, pen)))
}

fn card(pack: &IconPack, view: &View, pen: Pen) -> AnyElement {
    let on = view.icons == pack.id;
    let id = SharedString::from(format!("icons-{}", pack.id));
    let g = &pen.p.glass;
    let fill = rgba(g.fill);
    let icons = if pack.path.is_empty() {
        sample_imgs(&pack.id, g.ink_2)
    } else {
        let paths = view.pack_samples.get(&pack.id).cloned();
        paths
            .unwrap_or_default()
            .into_iter()
            .map(path_img)
            .collect()
    };
    let row = div()
        .h(px(ICON))
        .flex()
        .gap(px(9.0))
        .children(icons.into_iter().map(|icon| icon.size(px(ICON))));
    let ring = div()
        .absolute()
        .inset_0()
        .rounded(px(RADIUS))
        .border_1()
        .border_color(rgba(pen.p.ring));
    let card = div()
        .id(id.clone())
        .relative()
        .min_w(px(0.0))
        .pt(px(11.0))
        .px(px(12.0))
        .pb(px(9.0))
        .flex()
        .flex_col()
        .rounded(px(RADIUS))
        .bg(rgba(g.field))
        .hover(move |s| s.bg(fill))
        .cursor_pointer()
        .on_press(pen.styles(StyleEvent::WearIcons(pack.id.clone())))
        .child(row)
        .children(names(&pack.name, &pack.from, pen))
        .child(ring)
        .when(on, |card| card.child(chosen_line(RADIUS, -1.0, pen)));
    focusable(card, &id, RADIUS, rgba(pen.p.accent_primary)).into_any_element()
}
