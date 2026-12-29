//! The buttons of the top strip.

use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::follow::Follow;
use crate::ui::icon::{CHROME_CLOSE, CHROME_MAXIMIZE, CHROME_MINIMIZE, CHROME_RESTORE, codicon};
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{AnyElement, App, SharedString, Window, WindowControlArea, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Under the button that closes the window, as in every program of Windows.
const CLOSE: u32 = 0xd5_383b;

/// The buttons at the right end of the strip share a highlight.
pub(crate) fn right_strip() -> Strip {
    Strip::new("top-right", Axis::Across, m::RADIUS_ITEM)
}

const CONTROL_W: f32 = 42.0;

/// The three buttons of the window. Their signs are drawn by `control_signs`.
pub(crate) fn controls(maximized: bool, p: &Palette) -> gpui::Div {
    let maximize = if maximized { "Restore" } else { "Maximize" };
    div()
        .flex()
        .items_center()
        .child(control("win-min", "Minimize", p, WindowControlArea::Min))
        .child(control("win-max", maximize, p, WindowControlArea::Max))
        .child(control("win-close", "Close", p, WindowControlArea::Close))
}

fn control(
    id: &'static str,
    tip: &'static str,
    p: &Palette,
    area: WindowControlArea,
) -> AnyElement {
    let highlight = if matches!(area, WindowControlArea::Close) {
        gpui::rgb(CLOSE)
    } else {
        rgba(p.bg_surface)
    };
    let button = div()
        .id(id)
        .child(probe_area(id))
        // occlude: перекрывает корневой Drag-hitbox титлбара (иначе NCHITTEST
        // вернул бы HTCAPTION и клик утёк бы в драг окна)
        .occlude()
        .window_control_area(area)
        .w(px(CONTROL_W))
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .rounded(px(m::RADIUS_ITEM))
        .focus_ring(&format!("tbc:{id}"), m::RADIUS_ITEM, rgba(p.accent_primary))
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
        });
    right_strip()
        .cell(button, id, Ground::Hover(highlight))
        .into_any_element()
}

/// The signs of the three buttons. They are drawn together with the highlight:
/// the sign and the ground under it always belong to one state.
pub(crate) fn control_signs(
    maximized: bool,
    p: &Palette,
) -> impl Fn(Option<&str>) -> Option<AnyElement> + 'static {
    let (idle, bright) = (rgba(p.text_secondary), rgba(p.text_primary));
    let maximize = if maximized {
        CHROME_RESTORE
    } else {
        CHROME_MAXIMIZE
    };
    move |over| {
        let sign = |id: &str, glyph: &'static str, lit: gpui::Rgba| {
            let ink = if over == Some(id) { lit } else { idle };
            div()
                .w(px(CONTROL_W))
                .flex()
                .items_center()
                .justify_center()
                .child(control_icon(glyph).text_color(ink))
        };
        let signs = div()
            .absolute()
            .top_0()
            .right_0()
            .bottom_0()
            .flex()
            .items_center()
            .child(sign("win-min", CHROME_MINIMIZE, bright))
            .child(sign("win-max", maximize, bright))
            .child(sign("win-close", CHROME_CLOSE, gpui::rgb(0xff_ffff)));
        Some(signs.into_any_element())
    }
}

// The size of the sign as measured in the original program: 16 px of the font.
fn control_icon(glyph: &'static str) -> gpui::Div {
    let icon = codicon(glyph, 16.0);
    #[cfg(test)]
    let icon = icon.child(tests::GlyphInk);
    icon
}
/// A button with an icon. The icon brightens with the button.
pub(crate) fn action_button(
    id: &'static str,
    tip: &'static str,
    p: &Palette,
    active: bool,
    on_click: impl Fn(&mut Window, &mut App) + 'static,
    icon: gpui::Svg,
    // Beside the icon
    name: Option<&'static str>,
    // Whose highlight it shares; alone it has its own
    strip: Option<Strip>,
) -> impl IntoElement {
    let (hover_bg, bright) = (rgba(p.raise), rgba(p.text_primary));
    let ink = rgba(if active {
        p.text_primary
    } else {
        p.text_secondary
    });
    let group = SharedString::from(format!("qa-{id}"));
    let btn = div()
        .id(id)
        .group(group.clone())
        .occlude() // the strip under it moves the window
        .relative()
        // Popovers open at these bounds
        .child(probe_area(id))
        .flex_shrink_0()
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .map(|b| match name {
            Some(_) => b.px(px(11.0)).gap(px(7.0)),
            None => b.w(px(m::ICON_BUTTON_TITLEBAR)),
        })
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .when(active, |b| b.bg(hover_bg))
        .map(|b| match strip {
            Some(strip) => {
                let ground = if active {
                    Ground::Own
                } else {
                    Ground::Hover(hover_bg)
                };
                strip.cell(b, id, ground)
            }
            None => b.hover(move |s| s.bg(hover_bg)),
        })
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |w, cx| on_click(w, cx))
        .child(
            icon.text_color(ink)
                .group_hover(group.clone(), move |s| s.text_color(bright)),
        )
        .children(name.map(|name| {
            div()
                .text_size(px(m::FS_LINE))
                .text_color(ink)
                .follow("name", group, bright)
                .child(name)
        }));
    crate::ui::focus_ring::focusable(
        btn,
        &format!("tb:{id}"),
        m::RADIUS_ITEM,
        rgba(p.accent_primary),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Render, TestAppContext, VisualTestContext, point};

    struct Titlebar(bool);

    fn dark() -> &'static Palette {
        kamin_theme::ThemeKind::Dark.palette()
    }

    impl Render for Titlebar {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            crate::ui::focus_ring::begin_frame(window, cx);
            div()
                .w(px(126.))
                .h(px(200.))
                .relative()
                .child(right_strip().ground())
                .child(controls(false, dark()))
                .child(right_strip().over(control_signs(false, dark())))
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

    /// Whether a white sign and the red ground are painted. The highlight is
    /// told of the pointer after the frame that saw it.
    fn colors(cx: &mut VisualTestContext) -> (bool, bool) {
        for _ in 0..2 {
            cx.update(|window, cx| window.draw(cx).clear(cx));
        }
        cx.update(|window, _| {
            let quads = window.painted_quads();
            let has = |color: gpui::Rgba| {
                (quads.iter()).any(|q| q.background.as_solid() == Some(color.into()))
            };
            (has(gpui::rgb(0xff_ffff)), has(gpui::rgb(CLOSE)))
        })
    }

    #[gpui::test]
    fn close_hover_paints_glyph_and_background_together(cx: &mut TestAppContext) {
        let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
        cx.update(crate::startup::configure);
        let (view, cx) = cx.add_window_view(|_, _| Titlebar(false));
        cx.update(|window, cx| window.simulate_mouse_move(point(px(60.), px(150.)), cx));
        let idle = colors(cx);
        cx.update(|window, cx| window.simulate_mouse_move(point(px(105.), px(18.)), cx));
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
