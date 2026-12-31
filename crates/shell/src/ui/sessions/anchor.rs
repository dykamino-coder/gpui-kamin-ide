//! The row already registers its bounds with CHATS. Its floating actions use
//! that very same spring, including when a selected row has no visible hover.

use super::pill;
use super::row::CHATS;
use crate::colors::rgba;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Sample;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use std::cell::RefCell;

pub fn anchor_for(id: &str) -> Option<[f32; 4]> {
    CHATS.bounds(id)
}

#[derive(Clone, Copy, PartialEq)]
struct Face {
    project: bool,
    width: f32,
}

#[derive(Clone)]
struct Travel {
    key: String,
    from: Face,
    to: Face,
    distance: f32,
    start_share: f32,
}

thread_local! {
    static LAST: RefCell<Option<Travel>> = const { RefCell::new(None) };
}

pub fn clear_pill_anchor() {
    LAST.set(None);
}

impl Travel {
    fn share(&self, y: f32) -> f32 {
        if self.distance.abs() < 0.1 {
            0.0
        } else {
            self.start_share * (y / self.distance).clamp(0.0, 1.0)
        }
    }

    fn sample(&self, outgoing: bool, right: bool) -> Sample {
        let y = CHATS.displacement(&self.key);
        let remaining = self.share(y);
        let width = self.to.width + (self.from.width - self.to.width) * remaining;
        let original = if outgoing {
            self.from.width
        } else {
            self.to.width
        };
        let opacity = if self.from == self.to {
            1.0
        } else if outgoing {
            remaining
        } else {
            1.0 - remaining
        };
        Sample {
            y,
            x: if right { 0.0 } else { self.to.width - width },
            width: width / original,
            opacity,
            follows_row: true,
        }
    }
}

fn centre(id: &str) -> Option<f32> {
    let [_, y, _, h] = anchor_for(id)?;
    Some(y + h * 0.5)
}

/// Only the destination has handlers. A departing set of signs has no hit
/// targets, even on a reversal before it has finished fading.
pub(super) fn follow(id: &str, width: f32, right: bool, inner: AnyElement) -> AnyElement {
    let to = Face {
        project: id.starts_with("grp:"),
        width,
    };
    let travel = LAST.with_borrow_mut(|last| {
        if let Some(trip) = last
            && trip.key == id
            && trip.to == to
        {
            return trip.clone();
        }
        let mut trip = Travel {
            key: id.to_owned(),
            from: to,
            to,
            distance: 0.0,
            start_share: 1.0,
        };
        if let Some(prev) = last
            && let Some((from, dest)) = centre(&prev.key).zip(centre(id))
        {
            trip.from = prev.to;
            let delta = CHATS.displacement(id);
            let remaining = prev.share(if delta.abs() > 0.1 {
                delta - (from - dest)
            } else {
                CHATS.displacement(&prev.key)
            });
            if prev.from != prev.to {
                if prev.from == to {
                    trip.start_share = 1.0 - remaining;
                } else if prev.to == to {
                    trip.from = prev.from;
                    trip.start_share = remaining;
                }
            }
            trip.distance = if delta.abs() > 0.1 {
                delta
            } else {
                from - dest
            };
        }
        *last = Some(trip.clone());
        trip
    });
    let mut body = div()
        .relative()
        .w(px(width))
        .h(px(kamin_metrics::SIDEBAR_ROW_HEIGHT));
    if travel.from != to && travel.distance.abs() > 0.1 {
        let old = travel.clone();
        let face = old.from;
        let p = kamin_theme::current_palette();
        let glyph = |name| {
            div()
                .size(px(pill::BUTTON))
                .flex()
                .items_center()
                .justify_center()
                .child(ui_icon(name, 14.0).text_color(rgba(p.glass.ink_2)))
        };
        let ghost = pill::shell("previous-actions".into(), p)
            .absolute()
            .top_0()
            .left_0()
            .child(glyph(if face.project { "plus" } else { "pencil" }))
            .when(face.width > pill::actions_width(false), |el| {
                el.child(glyph(if face.project {
                    "folder-open"
                } else {
                    "unplug"
                }))
            })
            .child(glyph("trash-2"));
        body = body.child(CHATS.passenger(ghost, move || old.sample(true, right)));
    }
    body.child(CHATS.passenger(inner, move || travel.sample(false, right)))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_faces_share_the_remaining_distance() {
        let from = Face {
            project: false,
            width: pill::actions_width(true),
        };
        let to = Face {
            project: true,
            width: pill::actions_width(false),
        };
        for distance in [-48.0, 48.0] {
            let trip = Travel {
                key: String::new(),
                from,
                to,
                distance,
                start_share: 1.0,
            };
            assert_eq!(trip.share(distance), 1.0);
            assert_eq!(trip.share(distance * 0.5), 0.5);
            assert_eq!(trip.share(0.0), 0.0);
        }
    }
}
