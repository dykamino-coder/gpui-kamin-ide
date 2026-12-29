//! The place at the right where the canvas is scrolled: over a chat the wheel
//! belongs to the chat. It shows the whole canvas small, a mark for each chat.

use super::places::{GAP, Place};
use crate::colors::{rgba, tint};
use crate::root::RootView;
use crate::ui::sessions::mark::own_color;
use gpui::prelude::*;
use gpui::{AnyElement, Context, MouseButton, MouseDownEvent, div, px};
use kamin_theme::Palette;

/// Kept free of chats while the canvas scrolls.
pub(super) const LANE: f32 = 56.0;
const WIDTH: f32 = 36.0;
const MARK: f32 = 6.0;
/// The canvas starts this far inside of the lane.
const SIDE: f32 = 4.0;

impl RootView {
    /// Points of the lane for one point of the canvas.
    pub(super) fn lane_share(&self) -> f32 {
        let [.., height] = self.zen_area();
        let whole = height + f32::from(self.zen.scroll.max_offset().y).max(0.0);
        (height - 2.0 * GAP) / whole
    }

    /// `whole`: the height of the canvas. Nothing while all of it is on screen.
    pub(super) fn zen_lane(
        &self,
        whole: f32,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let [_, top, width, height] = self.zen_area();
        if whole <= height + 1.0 {
            return None;
        }
        let share = (height - 2.0 * GAP) / whole;
        let thumb = (self.zen.scrolled() * share, height * share);
        let color = |id: &str| {
            let session = self
                .sessions
                .as_ref()?
                .sessions
                .iter()
                .find(|s| s.id == id)?;
            own_color(session, p)
        };
        let marks = self.zen.stand.iter().map(|(id, place)| {
            let Place { x, y, w, h } = *place;
            div()
                .absolute()
                .left(px(SIDE
                    + (x + w / 2.0) / (width - LANE) * (WIDTH - 2.0 * SIDE)
                    - MARK / 2.0))
                .top(px((y + h / 2.0) * share - MARK / 2.0))
                .size(px(MARK))
                .rounded(px(2.0))
                .bg(color(id).unwrap_or_else(|| {
                    if self.active_session() == Some(id) {
                        rgba(p.accent_primary)
                    } else {
                        tint(rgba(p.text_muted), 0.7)
                    }
                }))
        });
        let ink = rgba(p.text_primary);
        let lane = div()
            .id("zen-lane")
            .absolute()
            .top(px(GAP))
            .bottom(px(GAP))
            .right(px((LANE - WIDTH) / 2.0))
            .w(px(WIDTH))
            .rounded(px(12.0))
            .bg(tint(ink, 0.05))
            .child(crate::probe::registry::probe_area("zen-lane"))
            .child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .top(px(thumb.0))
                    .h(px(thumb.1))
                    .rounded(px(12.0))
                    .bg(tint(ink, 0.10))
                    .border_1()
                    .border_color(tint(ink, 0.12)),
            )
            .children(marks)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, e: &MouseDownEvent, _, cx| {
                    let y = f32::from(e.position.y);
                    let on = y - top - GAP;
                    if on < thumb.0 || on > thumb.0 + thumb.1 {
                        let most = whole - height;
                        this.zen
                            .scroll_to((on / share - height / 2.0).clamp(0.0, most));
                    }
                    this.lane_press(y);
                    cx.notify();
                }),
            );
        Some(lane.into_any_element())
    }
}
