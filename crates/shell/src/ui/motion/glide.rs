//! The grounds of a list, a row of tabs or a column of buttons: one that goes
//! with the pointer and one under what is chosen. They travel from item to item
//! instead of blinking.
//!
//! The items say where they stand, which of them is under the pointer and which
//! is chosen. The grounds are painted before the items (`ground`), so they lie
//! under the text. The view of `layer` sets them out; while one moves nothing is
//! drawn anew, the window only asks for its new place
//! (`Window::paint_moving_quad`).

mod cells;

use super::go;
use super::track::Track;
pub(crate) use cells::{Axis, Ground};
use cells::{Cell, State};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, EntityId, Pixels, SharedString, Window, canvas, div, point,
    px, size,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

thread_local! {
    static STRIPS: RefCell<HashMap<&'static str, Rc<RefCell<State>>>> = RefCell::default();
}

/// The items that share their grounds.
#[derive(Clone, Copy)]
pub(crate) struct Strip {
    name: &'static str,
    axis: Axis,
    radius: f32,
}

impl Strip {
    pub(crate) const fn new(name: &'static str, axis: Axis, radius: f32) -> Self {
        Self { name, axis, radius }
    }

    /// Of one of several alike: a list in each of two panels.
    pub(crate) fn named(name: &str, axis: Axis, radius: f32) -> Self {
        Self::new(crate::activity::intern(name), axis, radius)
    }

    fn state(self) -> Rc<RefCell<State>> {
        STRIPS.with_borrow_mut(|strips| strips.entry(self.name).or_default().clone())
    }

    /// `item` takes part.
    pub(crate) fn cell<E>(self, item: E, key: impl Into<SharedString>, ground: Ground) -> E
    where
        E: StatefulInteractiveElement + ParentElement + Styled,
    {
        self.cell_with(item, key, ground, |_| {})
    }

    /// The same for an item that wants to know of the pointer too: an element
    /// has one listener for it.
    pub(crate) fn cell_with<E>(
        self,
        item: E,
        key: impl Into<SharedString>,
        ground: Ground,
        on_hover: impl Fn(bool) + 'static,
    ) -> E
    where
        E: StatefulInteractiveElement + ParentElement + Styled,
    {
        let key: SharedString = key.into();
        let (hover, place) = (self.state(), self.state());
        let hover_key = key.clone();
        item.relative()
            .on_hover(move |inside, _, cx| {
                on_hover(*inside);
                let view = {
                    let mut state = hover.borrow_mut();
                    if *inside {
                        state.over = Some(hover_key.clone());
                    } else if state.over.as_ref() == Some(&hover_key) {
                        state.over = None;
                    }
                    state.view
                };
                // The listener may run while a frame is drawn: the layer is
                // told when that frame is done.
                if let Some(view) = view {
                    cx.defer(move |cx| cx.notify(view));
                }
            })
            .child(
                canvas(
                    move |bounds, window, _| {
                        let view = window.content_mask().bounds;
                        let cell = Cell {
                            bounds,
                            ground,
                            seen: true,
                            whole: view.intersect(&bounds) == bounds,
                        };
                        place.borrow_mut().cells.insert(key, cell);
                    },
                    |_, (), _, _| {},
                )
                .absolute()
                .inset_0(),
            )
    }

    /// The grounds: a child of the box that holds the items, before them.
    pub(crate) fn ground(self) -> AnyElement {
        canvas(
            |_, _, _| {},
            move |area, (), window, _| {
                let state = self.state();
                let chosen = state.borrow().cells.values().any(|c| c.chosen().is_some());
                if chosen {
                    let state = state.clone();
                    window.paint_moving_quad(
                        area,
                        Rc::new(move || self.quad(&state.borrow().chosen)),
                    );
                }
                window.paint_moving_quad(area, Rc::new(move || self.quad(&state.borrow().hover)));
            },
        )
        .absolute()
        .inset_0()
        .into_any_element()
    }

    /// What moves the grounds: the last child of the same box.
    pub(crate) fn layer(self) -> AnyElement {
        self.over(|_| None)
    }

    /// The same with something drawn over the items; it is told the key of the
    /// item under the pointer.
    pub(crate) fn over(
        self,
        face: impl Fn(Option<&str>) -> Option<AnyElement> + 'static,
    ) -> AnyElement {
        Layer {
            strip: self,
            face: Rc::new(face),
        }
        .into_any_element()
    }

    /// `items` between their grounds and what moves them.
    pub(crate) fn around(self, items: impl IntoElement) -> gpui::Div {
        div()
            .relative()
            .child(self.ground())
            .child(items)
            .child(self.layer())
    }

    /// Set the grounds out for where the items stand now, and count frames while
    /// one of them is on its way.
    fn proceed(self, window: &mut Window) {
        let state = self.state();
        let mut held = state.borrow_mut();
        if held.advance(self.axis) && !held.runs {
            held.runs = true;
            let state = state.clone();
            go(window, move |_| {
                let mut state = state.borrow_mut();
                state.runs = state.advance(self.axis);
                state.runs
            });
        }
    }

    fn quad(self, track: &Track) -> Option<(Bounds<Pixels>, Pixels, gpui::Hsla)> {
        let (span, color) = track.now()?;
        let (way, length) = (px(span.start), px((span.end - span.start).max(8.0)));
        let (side, thick) = (px(span.side), px(span.thick));
        let bounds = match self.axis {
            Axis::Across => Bounds::new(point(way, side), size(length, thick)),
            Axis::Down => Bounds::new(point(side, way), size(thick, length)),
        };
        Some((bounds, px(self.radius), color.into()))
    }
}

type Face = Rc<dyn Fn(Option<&str>) -> Option<AnyElement>>;

#[derive(IntoElement)]
struct Layer {
    strip: Strip,
    face: Face,
}

impl RenderOnce for Layer {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let (strip, face) = (self.strip, self.face);
        // The items before it have been laid out: forget those that are gone. In a
        // window that opens the view below is laid out before them, and nothing
        // draws it again.
        let settle = canvas(
            move |_, window, _| {
                let mouse = window.mouse_position();
                strip.state().borrow_mut().settle(mouse);
                strip.proceed(window);
            },
            |_, (), _, _| {},
        );
        div()
            .absolute()
            .inset_0()
            .child(settle.absolute().inset_0())
            .child(
                crate::ui::ticking::alone(
                    strip.name,
                    move || Motor {
                        strip,
                        face: None,
                        id: None,
                    },
                    move |motor: &mut Motor| motor.face = Some(face.clone()),
                )
                .absolute()
                .inset_0(),
            )
    }
}

struct Motor {
    strip: Strip,
    face: Option<Face>,
    id: Option<EntityId>,
}

/// The list is gone. When it comes again nothing glides out of its past.
impl std::ops::Drop for Motor {
    fn drop(&mut self) {
        // The thread may be ending.
        let state = STRIPS.try_with(|all| all.borrow().get(self.strip.name).cloned());
        if let Ok(Some(state)) = state
            && self.id.is_some()
            && state.borrow().view == self.id
        {
            state.take();
        }
    }
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let state = self.strip.state();
        self.id = Some(cx.entity_id());
        state.borrow_mut().view = self.id;
        self.strip.proceed(window);
        let over = state.borrow().over.clone();
        let face = (self.face.as_ref()).and_then(|face| face(over.as_deref()));
        div().size_full().relative().children(face)
    }
}

#[cfg(test)]
#[path = "glide_tests.rs"]
mod tests;
