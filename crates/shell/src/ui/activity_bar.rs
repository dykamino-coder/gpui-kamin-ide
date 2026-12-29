//! The strip of the sidebar: the gear of Customize, the tools and the menu.

use crate::ui::activate::Activate;
pub use crate::ui::activity::glyphs::{tool_glyph_group_hover, tool_glyph_split};
use crate::ui::activity::tile::{tile_button, tool_tiles};
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, MouseButton, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::{PanelSlot, PanelState};
use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub(crate) fn activity_bar(
    state: &PanelState,
    active: Option<&str>,
    customize_active: bool,
    // Индекс вставки при tool-drag над баром (`.dropPlaceholder`)
    drop_index: Option<usize>,
    // `data-activity-drop="blocked"`: тул уже пришпилен к этому слоту —
    // дроп будет отвергнут, подсветка красная (`useActivityDropTarget.ts:37`)
    drop_blocked: bool,
    // id перетаскиваемой плитки: `.tileDragging > .btn { opacity: .3 }`
    dragging: Option<&str>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let toggle = || {
        let tx = tx.clone();
        move || {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ToggleCustomize));
        }
    };
    let (by_key, by_mouse) = (toggle(), toggle());
    let gear = tile_button(
        "customize".into(),
        "gear",
        "Customize".into(),
        customize_active,
        false,
        p,
    )
    .on_keyboard_activate(move |_, _| by_key())
    .on_mouse_down(MouseButton::Left, move |_, _, _| by_mouse())
    .focus_ring("activity:customize", m::RADIUS_SM, rgba(p.accent_primary));
    div()
        .id("activity-bar")
        .relative()
        .flex_shrink_0()
        // gpui/taffy — border-box: чтобы зазор `.body gap 8` не съедал ширину
        // бара, прибавляем 4 к ширине, а не отнимаем из неё
        // (иначе плитки уезжали на 2px влево)
        .w(px(m::ACTIVITY_BAR_WIDTH + 4.0))
        .h_full()
        .pr(px(4.0))
        .flex()
        .flex_col()
        .items_center()
        // Оригинал: `.bar` gap 8 между группами (gear / list / picker),
        // `.list` внутри = 2px между плитками
        .gap(px(m::SPACE_2))
        .py(px(m::SPACE_3))
        .child(probe_area("activity-bar"))
        // `data-activity-drop` в оригинале висит и на самом `<nav>` бара —
        // колонка иконок тонируется вместе с картой. Скругления
        // у нава нет, поэтому радиус 0. Ширина тинта — ровно `<nav>` 48, а не
        // весь бокс 52 с компенсирующим `pr 4`; красное blocked-состояние
        // раньше терялось.
        .child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .bottom_0()
                .w(px(m::ACTIVITY_BAR_WIDTH))
                .children(crate::ui::drop_hint::card_drop_r(
                    drop_index.is_some() || drop_blocked,
                    drop_blocked,
                    m::RADIUS_MD,
                    p,
                )),
        )
        .child(gear)
        .child(tool_tiles(
            PanelSlot::Sidebar,
            state,
            active,
            drop_index,
            dragging,
            p,
            tx,
        ))
        .child(crate::ui::slot_tabs::dots(PanelSlot::Sidebar, false, tx, p))
        .into_any_element()
}
