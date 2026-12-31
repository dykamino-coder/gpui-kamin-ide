//! The sheet at the right edge, where the strip of the tools is otherwise: it
//! shows the whole canvas small, a mark for each chat, and scrolls it. Over a
//! chat the wheel belongs to the chat.

use super::places::Place;
use crate::colors::{rgba, tint};
use crate::root::RootView;
use crate::ui::card::{Bar, bar};
use crate::ui::sessions::mark::{alert, own_color};
use crate::ui::sessions::status_dot::problem;
use gpui::prelude::*;
use gpui::{AnyElement, Context, MouseButton, MouseDownEvent, div, px};
use kamin_metrics::{RADIUS_ITEM, RIGHT_RAIL_WIDTH as WIDTH, gap};
use kamin_theme::Palette;

const MARK: f32 = 6.0;
/// The mark of a chat with a problem, the sign of the list and the tabs: as large
/// as this, or as its column leaves a gap to the next one.
const ALERT: f32 = 12.0;
/// The small canvas starts this far inside of the sheet, and the thumb.
const SIDE: f32 = 12.0;
const THUMB: f32 = 8.0;

impl RootView {
    /// Points of the sheet for one point of the canvas.
    pub(super) fn lane_share(&self) -> f32 {
        let [.., height] = self.zen_area();
        let whole = height + f32::from(self.zen.scroll.max_offset().y).max(0.0);
        (height - 2.0 * gap()) / whole
    }

    /// `whole`: the height of the canvas. Without a thumb while all of it is on
    /// the screen.
    pub(super) fn zen_lane(
        &self,
        whole: f32,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let [_, top, width, height] = self.zen_area();
        let scrolls = whole > height + 1.0;
        let share = (height - 2.0 * gap()) / whole;
        let thumb = (self.zen.scrolled() * share, height * share);
        let chat = |id: &str| {
            let all = &self.sessions.as_ref()?.sessions;
            all.iter().find(|s| s.id == id)
        };
        let marks = self.zen.stand.iter().map(|(id, place)| {
            let Place { x, y, w, h } = *place;
            let narrow = (WIDTH - 2.0 * SIDE) / (width - WIDTH);
            let at = |side: f32| {
                let across = (x + w / 2.0) * narrow;
                div()
                    .absolute()
                    .left(px(SIDE + across - side / 2.0))
                    .top(px((y + h / 2.0) * share - side / 2.0))
            };
            let chat = chat(id);
            if chat.is_some_and(|chat| problem(chat).is_some()) {
                let side = (w * narrow - 1.0).floor().clamp(MARK, ALERT);
                return at(side).child(alert(side, p));
            }
            at(MARK).size(px(MARK)).rounded(px(2.0)).bg(chat
                .and_then(|chat| own_color(chat, p))
                .unwrap_or_else(|| {
                    if self.active_session() == Some(id) {
                        rgba(p.accent_primary)
                    } else {
                        tint(rgba(p.text_muted), 0.7)
                    }
                }))
        });
        div()
            .id("zen-lane")
            .absolute()
            .top(px(gap()))
            .bottom(px(gap()))
            .right_0()
            .w(px(WIDTH))
            .child(crate::probe::registry::probe_area("zen-lane"))
            .child(bar(p, Bar::Right))
            .when(scrolls, |sheet| {
                sheet.child(
                    div()
                        .absolute()
                        .left(px(THUMB))
                        .right(px(THUMB))
                        .top(px(thumb.0 + THUMB))
                        .h(px((thumb.1 - 2.0 * THUMB).max(THUMB)))
                        .rounded(px(RADIUS_ITEM))
                        .bg(rgba(p.raise)),
                )
            })
            .children(marks)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, e: &MouseDownEvent, _, cx| {
                    if !scrolls {
                        return;
                    }
                    let y = f32::from(e.position.y);
                    let on = y - top - gap();
                    if on < thumb.0 || on > thumb.0 + thumb.1 {
                        let most = whole - height;
                        this.zen
                            .scroll_to((on / share - height / 2.0).clamp(0.0, most));
                    }
                    this.lane_press(y);
                    cx.notify();
                }),
            )
            .into_any_element()
    }
}
