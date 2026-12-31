//! The strip at the left edge of the window: the logo, the tools of the
//! sidebar, the brightness and the settings. It lies on the picture.

pub use crate::ui::activity::glyphs::tool_glyph_split;
use crate::ui::activity::tile::{LEFT_SIDE, strip, tile_button, tool_tiles};
use crate::ui::ds::buttons;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::{PanelSlot, PanelState};
use crate::colors::rgba;
use crate::events::CzEvent;
use crate::events::StyleEvent;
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
    // The tool is pinned here already: the drop will be refused
    drop_blocked: bool,
    dragging: Option<&str>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let light = kamin_theme::current_is_light();
    let (moon, tip, next) = if light {
        ("sun", "Dark theme", "dark")
    } else {
        ("moon", "Light theme", "light")
    };
    let bottom = |id: &'static str, icon, label: &str, active, event: ShellEvent| {
        let tx = tx.clone();
        let strip = strip(PanelSlot::Sidebar);
        let tile = tile_button(
            id.into(),
            icon,
            label.into(),
            LEFT_SIDE,
            active,
            false,
            strip,
            p,
        )
        .child(probe_area(id));
        buttons::action(
            tile,
            &format!("activity:{id}"),
            m::RADIUS_ITEM,
            p,
            move |_, _| {
                let _ = tx.try_send(event.clone());
            },
        )
    };
    div()
        .id("activity-bar")
        .relative()
        .flex_shrink_0()
        .w(px(m::LEFT_RAIL_WIDTH))
        .h_full()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(m::SPACE_2))
        .pb(px(m::RAIL_BOTTOM))
        .bg(rgba(p.glass.rail))
        .child(probe_area("activity-bar"))
        .child(
            div()
                .absolute()
                .top_0()
                .right_0()
                .bottom_0()
                .w(px(1.0))
                .bg(rgba(p.line)),
        )
        .child(
            div()
                .absolute()
                .inset_0()
                .children(crate::ui::drop_hint::card_drop_r(
                    drop_index.is_some() || drop_blocked,
                    drop_blocked,
                    0.0,
                    p,
                )),
        )
        .child(
            crate::ui::titlebar::moves_window(div().id("logo"))
                .relative()
                .child(probe_area("brand"))
                .w_full()
                .h(px(m::TITLEBAR_HEIGHT))
                .flex_shrink_0()
                .mb(px(m::gap() - m::SPACE_2))
                .pt(px(10.0))
                .flex()
                .justify_center()
                .child(crate::ui::icon::mark(46.0)),
        )
        .child(strip(PanelSlot::Sidebar).ground())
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
        .child(div().flex_1())
        .child(bottom(
            "theme-toggle",
            moon,
            tip,
            false,
            ShellEvent::Style(StyleEvent::Brightness(next)),
        ))
        .child(bottom(
            "customize",
            "gear",
            "Customize",
            customize_active,
            ShellEvent::Cz(CzEvent::ToggleCustomize),
        ))
        .child(strip(PanelSlot::Sidebar).layer())
        .into_any_element()
}
