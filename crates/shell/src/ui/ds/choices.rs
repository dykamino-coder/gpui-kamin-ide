//! A choice on a panel. The strip owns both moving grounds and the row
//! owns its ink, focus and input. An unavailable item owns none of the input.

use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::{SharedString, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

#[derive(Clone, Copy)]
pub(crate) struct Choices {
    strip: Strip,
    radius: f32,
}

impl Choices {
    pub(crate) const fn list(name: &'static str) -> Self {
        Self::new(name, Axis::Down, m::RADIUS_ITEM)
    }

    pub(crate) const fn new(name: &'static str, axis: Axis, radius: f32) -> Self {
        Self {
            strip: Strip::new(name, axis, radius),
            radius,
        }
    }

    /// For scrolling lists, keep this wrapper outside the scroll container.
    pub(crate) fn around(self, content: impl IntoElement) -> gpui::Div {
        self.strip.around(content)
    }

    pub(crate) fn item(
        self,
        id: impl Into<SharedString>,
        selected: bool,
        p: &Palette,
        choose: impl Fn() + 'static,
    ) -> impl IntoElement + StatefulInteractiveElement + ParentElement + Styled {
        let key = id.into();
        let bright = rgba(p.text_primary);
        let ground = Ground::of(selected, rgba(p.bg_surface), rgba(p.raise));
        self.strip
            .cell(div().id(key.clone()), key.clone(), ground)
            .focus_ring(&key, self.radius, rgba(p.accent_primary))
            .flex()
            .rounded(px(self.radius))
            .text_color(if selected {
                bright
            } else {
                rgba(p.text_secondary)
            })
            .cursor_pointer()
            .hover(move |s| s.text_color(bright))
            .on_press(move |_, _| choose())
    }

    /// No listener, no focus handle, no moving hover target.
    pub(crate) fn disabled(
        self,
        id: impl Into<SharedString>,
        p: &Palette,
    ) -> gpui::Stateful<gpui::Div> {
        let key: SharedString = id.into();
        div()
            .id(key)
            .flex()
            .rounded(px(self.radius))
            .text_color(rgba(p.text_disabled))
            .cursor(gpui::CursorStyle::OperationNotAllowed)
    }
}
