//! Кнопка «N ▾» и поповер скрытых табов редактора.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::editor::tab_name::base_name;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn overflow(
    bar: gpui::Div,
    strip: gpui::Stateful<gpui::Div>,
    fit_all: bool,
    tabs: &[(String, bool, bool)],
    _widths: &[f32],
    active: usize,
    _available_w: f32,
    viewport_w: f32,
    viewport_h: f32,
    overflow_open: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let mut bar = bar;
    // «N ▾» + deferred-поповер скрытых табов (паттерн overflow чипов)
    bar = bar.child(strip);
    if !fit_all {
        let mut btn = super::tab_overflow_chrome::button("ftabs-overflow".into(), p)
            .focus_ring("ftabs-overflow", 4.0, rgba(p.accent_primary))
            .tooltip(crate::ui::tooltip::tooltip("More open files"))
            .on_press({
                let tx = tx.clone();
                move |_, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow));
                }
            });
        if overflow_open {
            let mut menu = super::tab_overflow_chrome::menu(
                "file-tabs-overflow-menu".into(),
                "ftabs-overflow",
                [viewport_w, viewport_h],
                p,
            );
            // Меню перечисляет ВСЕ открытые файлы (`FileViewerTabs.tsx:214`),
            // а не только скрытые: у оригинала это «список открытых», а не
            // «остаток, не влезший в стрип»
            for (i, (path, dirty, pinned)) in tabs.iter().enumerate() {
                let name = base_name(path);
                // .overflowItem: 5/8, gap 6, text-secondary, hover surface-hover
                let tx = tx.clone();
                menu = menu.child(
                    super::tab_overflow_chrome::item(
                        SharedString::from(format!("ftov-{i}")),
                        i == active,
                        p,
                    )
                    .focus_ring(&format!("ftov-{i}"), 4.0, rgba(p.accent_primary))
                    // `title={t.path}` — усечённое имя иначе не прочитать
                    .tooltip(crate::ui::tooltip::tooltip(path.clone()))
                    // `.pinIcon { font-size: 11px; opacity: .7 }`
                    .when(*pinned, |el| {
                        el.child(crate::ui::icon::codicon("\u{eba0}", 16.0).opacity(0.7))
                    })
                    .on_press(move |_, cx| {
                        cx.stop_propagation();
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::SelectEditorTab(i)));
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow));
                    })
                    .child(
                        crate::icon_theme::file_img(&name)
                            .flex_shrink_0()
                            .w(px(14.0))
                            .h(px(14.0)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .overflow_hidden()
                            .text_ellipsis()
                            .whitespace_nowrap()
                            .child(name.clone()),
                    )
                    // `.dirty` — тот же ГЛИФ ●, что в табе (fs 10), а не
                    // нарисованный круг
                    .when(*dirty, |el| {
                        el.child(
                            div()
                                .text_size(px(10.0))
                                .line_height(px(10.0))
                                .text_color(rgba(p.accent_orange))
                                .child("\u{25cf}"),
                        )
                    }),
                );
            }
            btn = btn.child(crate::ui::overlay_cover::window_overlay(menu, 60));
        }
        bar = bar.child(btn);
    }
    bar.into_any_element()
}
