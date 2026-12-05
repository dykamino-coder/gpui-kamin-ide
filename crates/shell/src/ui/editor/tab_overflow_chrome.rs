//! Общие кнопка и меню переполнения редакторских вкладок.
use crate::colors::{rgba, tint};
use gpui::{SharedString, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) fn button(id: SharedString, p: &Palette) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_center()
        .w(px(24.0))
        .h(px(24.0))
        .mr(px(m::SPACE_1))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .hover(|s| {
            s.bg(rgba(p.bg_surface_hover))
                .text_color(rgba(p.text_primary))
        })
        .child(crate::ui::icon::codicon(
            crate::ui::icon::CHEVRON_DOWN,
            16.0,
        ))
}

pub(crate) fn menu(id: SharedString, viewport_h: f32, p: &Palette) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .occlude()
        .absolute()
        .top(px(26.0))
        .right(px(-m::SPACE_1))
        .min_w(px(200.0))
        .max_w(px(360.0))
        .max_h(px((0.6 * viewport_h).max(120.0)))
        .overflow_y_scroll()
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .shadow(vec![gpui::BoxShadow {
            color: gpui::Rgba {
                r: 0.,
                g: 0.,
                b: 0.,
                a: 0.3,
            }
            .into(),
            offset: gpui::point(px(0.), px(6.)),
            blur_radius: px(24.),
            spread_radius: px(0.),
            inset: false,
        }])
        .p(px(m::SPACE_1))
        .flex()
        .flex_col()
}

pub(crate) fn item(id: SharedString, active: bool, p: &Palette) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(6.0))
        .px(px(m::SPACE_2))
        .py(px(5.0))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .when(active, |d| {
            d.bg(tint(rgba(p.accent_primary), 0.16))
                .text_color(rgba(p.text_primary))
        })
        .when(!active, |d| {
            d.hover(|s| {
                s.bg(rgba(p.bg_surface_hover))
                    .text_color(rgba(p.text_primary))
            })
        })
}
