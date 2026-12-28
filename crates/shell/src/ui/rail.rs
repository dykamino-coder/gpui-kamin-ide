//! Рейка правой колонки: плитки тулов.

use crate::activity::{PanelSlot, PanelState};
use crate::host_link::ShellEvent;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Вертикальный rail карты: 48px, тайлы 32×32 из pinned-модели слота.
pub(crate) fn rail(
    slot: PanelSlot,
    state: &PanelState,
    // Индекс вставки при драге над этим слотом + id перетаскиваемого тула
    drop_index: Option<usize>,
    dragging: Option<&str>,
    p: &Palette,
    bottom: bool,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    // Оригинал (ActivityBar.module.css): `.bar` gap 8 — только между
    // группами (list ↔ picker), а `.list` внутри = gap 2px между плитками.
    let mut r = div()
        .flex_shrink_0()
        .w(px(m::ACTIVITY_BAR_WIDTH))
        .h_full()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(m::SPACE_2))
        .py(px(m::SPACE_3))
        // Рейл — такая же дроп-зона слота, как карта (`data-activity-slot`)
        .relative()
        .children(crate::ui::drop_hint::card_drop_r(
            drop_index.is_some(),
            false,
            m::RADIUS_MD,
            p,
        ))
        .child(crate::probe::registry::probe_area(match slot {
            PanelSlot::RightTop => "rail-right-top",
            PanelSlot::RightBottom => "rail-right-bottom",
            _ => "rail-other",
        }));
    if bottom {
        r = r.justify_end();
    }

    let list = crate::ui::activity::tile::tool_tiles(
        slot,
        state,
        state.active.as_deref(),
        drop_index,
        dragging,
        p,
        tx,
    );

    let picker = crate::ui::slot_tabs::dots(slot, bottom, tx, p);

    // Порядок как в оригинале: top = {list, picker}; bottom (justify_end) = {picker, list}
    if bottom {
        r = r.child(picker).child(list);
    } else {
        r = r.child(list).child(picker);
    }
    r.into_any_element()
}
