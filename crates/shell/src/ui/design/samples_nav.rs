//! Семплы: стрип табов, колонка иконок, дерево.

use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::activity::tile::{LEFT_SIDE, tile_button};
pub(crate) use crate::ui::design::samples_tree::sample_tree;
use crate::ui::design_samples::{DesignAction, DesignState};
use crate::ui::motion::glide::{Axis, Strip};
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn sample_tab_strip(
    st: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let strip = pane::tab_strip("design-tools");
    let mut items = div()
        .id("smp-tabs")
        .flex()
        .items_center()
        .gap(px(pane::TAB_GAP))
        .min_w(px(0.0))
        .w_full()
        .flex_wrap()
        .child(crate::probe::registry::probe_area("sample-tab-strip"));
    for (icon, label) in [
        ("terminal", "Terminal"),
        ("warning", "Problems"),
        ("output", "Output"),
    ] {
        let tx = tx.clone();
        let active = st.strip_tab == icon;
        let key: SharedString = format!("design-tool-{icon}").into();
        items = items.child(
            pane::tab(key.clone(), strip, active, p)
                .child(pane::label(label, key, active, p))
                .on_press(move |_, _| {
                    let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(
                        DesignAction::PickStripTab(icon.into()),
                    )));
                }),
        );
    }
    let (page, message) = match st.strip_tab.as_str() {
        "terminal" => (0, "$ cargo test"),
        "warning" => (1, "No problems found"),
        _ => (2, "12 tests passed"),
    };
    super::readout::stack()
        .child(
            pane::tab_head(p)
                .h_auto()
                .min_h(px(m::PANEL_HEAD))
                .py(px(m::SPACE_1))
                .child(pane::tabs(strip, items)),
        )
        .child(super::showcase::content("demo-tab-body", page, message, p))
        .into_any_element()
}

pub(crate) fn sample_icon_column(
    st: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let strip = Strip::new("design-rail", Axis::Down, m::RADIUS_ITEM);
    let mut items = div().flex().flex_col().gap(px(m::SPACE_2));
    for (icon, label) in [
        ("folders", "Projects"),
        ("tree-view", "Folder tree"),
        ("search", "Search"),
        ("ellipsis", "More"),
    ] {
        let tx = tx.clone();
        let tile = tile_button(
            format!("design-rail-{icon}").into(),
            icon,
            label.into(),
            LEFT_SIDE,
            st.column_tile == icon,
            false,
            strip,
            p,
        );
        items = items.child(tile.on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(
                DesignAction::PickColumnTile(icon.into()),
            )));
        }));
    }
    strip.around(items).w(px(LEFT_SIDE)).into_any_element()
}
