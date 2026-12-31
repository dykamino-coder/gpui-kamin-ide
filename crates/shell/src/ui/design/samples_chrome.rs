//! Семплы дизайн-системы: заголовок секции, статус-бар, иконки панели.

use crate::colors::rgba;
use crate::colors::tint;
use crate::ui::design_panel::MONO;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Section header — тот же ландмарк, что PROJECTS/CUSTOMIZE в сайдбаре:
/// padding 8/12, fs-xs/500, text-muted, ss01
/// (`letter-spacing .08em` в gpui недоступен).
pub(crate) fn sample_section_header(p: &Palette) -> AnyElement {
    div()
        .px(px(12.0))
        .py(px(m::SPACE_2))
        .text_size(px(m::FS_XS))
        .font(crate::ui::typo::ss01(gpui::FontWeight::MEDIUM))
        .text_color(rgba(p.text_muted))
        .child("Section")
        .into_any_element()
}
/// Real status items on a separate track, so previewing them cannot move
/// the highlight of the application's own status bar.
pub(crate) fn sample_status_items(
    tx: &smol::channel::Sender<crate::host_link::ShellEvent>,
    p: &Palette,
) -> AnyElement {
    use crate::ui::motion::glide::{Axis, Strip};
    use crate::ui::status::item::{FONT, Sign, entry};
    let strip = Strip::new("preview-status", Axis::Across, m::RADIUS_XS);
    let tx = tx.clone();
    let demo = Box::new(move || {
        let _ = tx.try_send(crate::host_link::ShellEvent::Toast(
            crate::ui::toasts::Toast {
                id: format!("ds-status-{}", crate::ui::ds::state::next_id()),
                severity: "info".into(),
                message: "Sample workspace has three active extensions.".into(),
                ..Default::default()
            },
        ));
    });
    strip
        .around(
            div()
                .flex()
                .h(px(m::status_height()))
                .whitespace_nowrap()
                .text_size(px(FONT))
                .text_color(rgba(p.text_muted))
                .child(entry(
                    strip,
                    Sign::Dot(rgba(p.accent_green)),
                    "3 active",
                    "Sample extensions",
                    p,
                    Some(demo),
                ))
                .child(entry(
                    strip,
                    Sign::None,
                    "UTF-8",
                    "Sample encoding",
                    p,
                    None,
                )),
        )
        .into_any_element()
}
/// Семейство panel-иконок: тот же SVG-набор, что у LayoutToggles и
/// плейсхолдера — рамка + подсвеченный слот, подпись под иконкой.
pub(crate) fn sample_panel_icons(p: &Palette) -> AnyElement {
    use crate::ui::panel_placeholder::SlotIcon;
    let slots: [(SlotIcon, &'static str); 8] = [
        // Набор и порядок дословно из `component-samples-extra.tsx:198-200`:
        // «main» был потерян, «bottom» — лишний
        // `left` и `main` в `PanelIcon.tsx` рисуют ОДНУ фигуру (левый столбец),
        // поэтому обе подписи идут с одним вариантом enum
        (SlotIcon::Main, "left"),
        (SlotIcon::Main, "main"),
        (SlotIcon::MainBottom, "main-bottom"),
        (SlotIcon::Center, "center"),
        (SlotIcon::CenterBottom, "center-bottom"),
        (SlotIcon::Right, "right"),
        (SlotIcon::RightTop, "right-top"),
        (SlotIcon::RightBottom, "right-bottom"),
    ];
    // Иконки — прямые дети `.compInline` с gap space-2 (у нас стоял space-3)
    let mut row = div().flex().flex_wrap().gap(px(m::SPACE_2));
    for (slot, label) in slots {
        row = row.child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(4.0))
                .text_color(rgba(p.text_secondary))
                .child(crate::ui::panel_placeholder::slot_glyph_small_colored(
                    slot,
                    rgba(p.text_secondary),
                ))
                .child(
                    // Подпись — `<code class="codeInline">` с кеглем 10:
                    // моно, accent-primary на подложке accent 10 %, p 1/6,
                    // radius-xs (у нас был обычный muted-текст)
                    div()
                        .font_family(MONO)
                        .text_size(px(m::FS_SECONDARY))
                        .px(px(6.0))
                        .py(px(1.0))
                        .rounded(px(m::RADIUS_XS))
                        .bg(tint(rgba(p.accent_primary), 0.10))
                        .text_color(rgba(p.accent_primary))
                        .child(label),
                ),
        );
    }
    row.into_any_element()
}
