//! Кнопки титлбара: системные контролы и действия.

use crate::colors::{rgba, tint};
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::codicon;
use gpui::prelude::*;
use gpui::{AnyElement, App, SharedString, Window, WindowControlArea, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Оконный контрол: 36×36 круг (TitlebarButton.module.css).
pub(crate) fn control_button(
    id: &'static str,
    glyph: &'static str,
    tip: &'static str,
    p: &Palette,
    area: WindowControlArea,
    danger: bool,
) -> impl IntoElement {
    let (hover_bg, hover_fg) = if danger {
        (rgba(p.accent_red), rgba(p.bg_primary))
    } else {
        (rgba(p.bg_surface), rgba(p.text_primary))
    };
    div()
        .id(id)
        .group(id)
        .relative()
        .child(probe_area(id))
        // occlude: перекрывает корневой Drag-hitbox титлбара (иначе NCHITTEST
        // вернул бы HTCAPTION и клик утёк бы в драг окна)
        .occlude()
        .window_control_area(area)
        .w(px(m::ICON_BUTTON_TITLEBAR))
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .mx(px(m::SPACE_1))
        .flex()
        .items_center()
        .justify_center()
        .rounded_full()
        .focus_ring(
            &format!("tbc:{id}"),
            m::ICON_BUTTON_TITLEBAR / 2.0,
            rgba(p.accent_primary),
        )
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |window, _cx| match area {
            WindowControlArea::Min => window.minimize_window(),
            // `zoom_window()` на Windows умеет ТОЛЬКО разворачивать
            WindowControlArea::Max => crate::overlay::toggle_main_maximize(),
            // Через GracefulQuit: перед закрытием стэшится лейаут активной
            // сессии (см. frame_focus) — прямой remove_window его терял.
            WindowControlArea::Close => {
                if let Some(tx) = crate::host_link::event_tx() {
                    let _ = tx.try_send(crate::host_link::ShellEvent::Cz(
                        crate::events::CzEvent::GracefulQuit { handoff: false },
                    ));
                } else {
                    window.remove_window();
                }
            }
            WindowControlArea::Drag => {}
        })
        // Замер оригинала (CDP): computed font-size глифа = 16px, ink
        // 10.4×11.2 лог.; при 13 у нас выходило 6.4×8.0 — заметно мельче
        // Text inherits its color during layout. The pointer can be occluded
        // or yield to the keyboard before paint, so switch complete layers.
        .child(
            control_icon(glyph)
                .text_color(rgba(p.text_muted))
                .group_hover(id, |s| s.invisible()),
        )
        .child(
            div()
                .absolute()
                .inset_0()
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .bg(hover_bg)
                .invisible()
                .group_hover(id, |s| s.visible())
                .child(control_icon(glyph).text_color(hover_fg)),
        )
}
fn control_icon(glyph: &'static str) -> gpui::Div {
    let icon = codicon(glyph, 16.0);
    #[cfg(test)]
    let icon = icon.child(tests::GlyphInk);
    icon
}
/// Иконка-действие титлбара. Точные размеры per-кнопка:
/// quick-action/theme 28×28 r8; LayoutToggles 26×26 r12 (их CSS различается).
#[allow(clippy::too_many_arguments)]
pub(crate) fn action_button(
    id: &'static str,
    size: f32,
    radius: f32,
    tip: &'static str,
    p: &Palette,
    active: bool,
    muted: bool,
    on_click: impl Fn(&mut Window, &mut App) + 'static,
    child: AnyElement,
) -> impl IntoElement {
    let hover_bg = rgba(p.bg_surface);
    let mut btn = div()
        .id(id)
        // Группа для `group_hover` детей: у SVG цвет задан аргументом и на
        // `.hover()` кнопки не реагирует
        .group(SharedString::from(format!("qa-{id}")))
        .occlude() // не отдаёт клик корневому Drag титлбара
        // relative + probe_area: bounds триггера уходят в реестр, поповеры
        // считают анкор от НИХ (в оригинале — `getBoundingClientRect`
        // анкора), а не от зашитых офсетов
        .relative()
        .child(probe_area(id))
        .w(px(size))
        .h(px(size))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(radius))
        .cursor_pointer()
        // quickAction = text-secondary; theme .trigger = text-muted
        .text_color(rgba(if muted {
            p.text_muted
        } else {
            p.text_secondary
        }))
        .hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |w, cx| on_click(w, cx))
        .child(child);
    if active {
        btn = btn
            .bg(tint(rgba(p.accent_primary), 0.16))
            .text_color(rgba(p.text_primary));
    }
    crate::ui::focus_ring::focusable(btn, &format!("tb:{id}"), radius, rgba(p.accent_primary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Render, TestAppContext, VisualTestContext, point};

    struct Titlebar(bool);

    impl Render for Titlebar {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            crate::ui::focus_ring::begin_frame(window, cx);
            div()
                .size_full()
                .relative()
                .child(control_button(
                    "win-close",
                    crate::ui::icon::CHROME_CLOSE,
                    "Close",
                    kamin_theme::ThemeKind::Dark.palette(),
                    WindowControlArea::Close,
                    true,
                ))
                .when(self.0, |el| el.child(div().absolute().inset_0().occlude()))
        }
    }

    // The test renderer has no codicon atlas. Capture the same inherited
    // color as text at layout and paint a marker inside the glyph layer.
    #[derive(gpui::IntoElement)]
    pub(super) struct GlyphInk;

    impl RenderOnce for GlyphInk {
        fn render(self, window: &mut Window, _cx: &mut App) -> impl IntoElement {
            div()
                .absolute()
                .w(px(1.))
                .h(px(1.))
                .bg(window.text_style().color)
        }
    }

    fn colors(cx: &mut VisualTestContext) -> (bool, bool) {
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let p = kamin_theme::ThemeKind::Dark.palette();
            let quads = window.painted_quads();
            let has = |color| {
                quads
                    .iter()
                    .any(|q| q.background.as_solid() == Some(rgba(color).into()))
            };
            assert_ne!(has(p.text_muted), has(p.bg_primary), "one glyph is visible");
            (has(p.bg_primary), has(p.accent_red))
        })
    }

    #[gpui::test]
    fn close_hover_paints_glyph_and_background_together(cx: &mut TestAppContext) {
        let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
        cx.update(crate::startup::configure);
        let (view, cx) = cx.add_window_view(|_, _| Titlebar(false));
        cx.update(|window, cx| window.simulate_mouse_move(point(px(150.), px(100.)), cx));
        let idle = colors(cx);
        cx.update(|window, cx| window.simulate_mouse_move(point(px(18.), px(18.)), cx));
        let hovered = colors(cx);
        assert_eq!(idle, (false, false));
        assert_eq!(hovered, (true, true));
        view.update(cx, |view, cx| {
            view.0 = true;
            cx.notify();
        });
        let covered = colors(cx);
        cx.update(|window, cx| {
            window.dispatch_keystroke(gpui::Keystroke::parse("enter").unwrap(), cx);
        });
        view.update(cx, |view, cx| {
            view.0 = false;
            cx.notify();
        });
        let after_enter = colors(cx);
        assert_eq!(covered, idle, "covered control");
        assert!(
            after_enter == idle || after_enter == hovered,
            "mismatched close glyph after Enter"
        );
    }
}
