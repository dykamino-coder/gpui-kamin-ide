//! Фильтры серьёзности и лимиты строк панели Problems.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::icon::ui_icon;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const FILE_CAP_STEP: usize = 200;
pub(crate) const ROW_CAP: usize = 200;
pub(crate) use crate::file_names::dir_name;
// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// .countBtn: тумблер severity-фильтра в хедере.
pub(crate) fn count_btn(
    sev: u8,
    icon: &'static str,
    count: usize,
    active: bool,
    icon_color: gpui::Rgba,
    tip: &'static str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let id = SharedString::from(format!("prob-flt-{sev}"));
    let (raise, bright) = (rgba(p.raise), rgba(p.text_primary));
    let mut b = div()
        .id(id)
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(5.0))
        .h(px(26.0))
        .px(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(12.3))
        .text_color(rgba(p.text_muted))
        .child(ui_icon(icon, 14.0).text_color(if count > 0 {
            icon_color
        } else {
            rgba(p.text_muted)
        }))
        .child(format!("{count}"))
        .when(active, |b| b.bg(rgba(p.bg_surface)).text_color(bright));
    if count > 0 {
        let tx = tx.clone();
        b = b
            .cursor_pointer()
            .when(!active, |b| b.hover(move |s| s.bg(raise)))
            .tooltip(crate::ui::tooltip::tooltip(tip))
            .on_press(move |_, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::ToggleProblemsFilter(sev)));
            });
    }
    crate::ui::focus_ring::focusable(
        b,
        &format!("probflt:{sev}"),
        m::RADIUS_SM,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
