//! Фильтры серьёзности и лимиты строк панели Problems.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::ds::choices::Choices;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Axis;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const FILTERS: Choices = Choices::new("problem-filters", Axis::Across, m::RADIUS_SM);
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
    // An active filter can lose its last result. It must still be possible to clear it.
    let enabled = active || count > 0;
    let id = format!("prob-flt-{sev}");
    let content = div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_1))
        .h(px(m::SPACE_7))
        .px(px(m::SPACE_2))
        .text_size(px(m::FS_TAB))
        .child(ui_icon(icon, m::FS_SM).text_color(if enabled {
            icon_color
        } else {
            rgba(p.text_disabled)
        }))
        .child(format!("{count}"));
    if !enabled {
        return FILTERS.disabled(id, p).child(content).into_any_element();
    }
    let tx = tx.clone();
    FILTERS
        .item(id, active, p, move || {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ToggleProblemsFilter(sev)));
        })
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .child(content)
        .into_any_element()
}
