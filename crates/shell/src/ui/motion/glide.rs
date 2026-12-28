//! The grounds of a list, a row of tabs or a column of buttons: one that goes
//! with the pointer and one under what is chosen. They travel from item to item
//! instead of blinking.
//!
//! The items say where they stand, which of them is under the pointer and which
//! is chosen. The grounds are painted before the items (`ground`), so they lie
//! under the text. While one moves, only the small view of `layer` is drawn: it
//! counts the springs, and the window asks for the new place after recording
//! (`Window::paint_moving_quad`).

use super::track::{Span, Track};
use super::{Clock, next_frame};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, EntityId, Pixels, Point, Rgba, SharedString, Window, canvas,
    div, point, px, size,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

/// The highlight waits for the next item as long as the pointer needs to cross
/// the gap between two, in seconds.
const PATIENCE: f32 = 0.09;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Axis {
    Across,
    Down,
}

/// What an item asks of the strip.
#[derive(Clone, Copy)]
pub(crate) enum Ground {
    /// This colour under the pointer.
    Hover(Rgba),
    /// This colour while it is the chosen one; one item of a strip can be.
    Chosen(Rgba),
    /// It has a ground of its own or needs none.
    Own,
}

impl Ground {
    /// Of an item that is chosen or not.
    pub(crate) fn of(chosen: bool, chosen_color: Rgba, hover: Rgba) -> Self {
        if chosen {
            Self::Chosen(chosen_color)
        } else {
            Self::Hover(hover)
        }
    }
}

#[derive(Clone, Copy)]
struct Cell {
    bounds: Bounds<Pixels>,
    ground: Ground,
    /// Drawn since the layer was drawn last.
    seen: bool,
}

impl Cell {
    fn hover(&self) -> Option<Rgba> {
        match self.ground {
            Ground::Hover(color) => Some(color),
            _ => None,
        }
    }

    fn chosen(&self) -> Option<Rgba> {
        match self.ground {
            Ground::Chosen(color) => Some(color),
            _ => None,
        }
    }

    fn span(&self, axis: Axis) -> Span {
        let (from, to) = (self.bounds.origin, self.bounds.bottom_right());
        let (way, side) = match axis {
            Axis::Across => ((from.x, to.x), (from.y, to.y)),
            Axis::Down => ((from.y, to.y), (from.x, to.x)),
        };
        Span {
            start: way.0.into(),
            end: way.1.into(),
            side: side.0.into(),
            thick: (side.1 - side.0).into(),
        }
    }
}

#[derive(Default)]
struct State {
    cells: HashMap<SharedString, Cell>,
    over: Option<SharedString>,
    view: Option<EntityId>,
    hover: Track,
    chosen: Track,
    waits: f32,
    clock: Clock,
}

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
                    move |bounds, _, _| {
                        let cell = Cell {
                            bounds,
                            ground,
                            seen: true,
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
        // The items before it have been laid out: forget those that are gone.
        let settle = canvas(
            move |_, window, _| {
                let mouse = window.mouse_position();
                strip.state().borrow_mut().settle(mouse);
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

impl State {
    /// The items of this frame are known.
    fn settle(&mut self, mouse: Point<Pixels>) {
        self.cells.retain(|_, cell| std::mem::take(&mut cell.seen));
        let Some(over) = &self.over else { return };
        // The list went on under a resting pointer.
        let left = (self.cells.get(over)).is_none_or(|cell| !cell.bounds.contains(&mouse));
        if left {
            self.over = (self.cells.iter())
                .find(|(_, cell)| cell.bounds.contains(&mouse))
                .map(|(key, _)| key.clone());
        }
    }

    /// Go on by one frame; whether another one is needed.
    fn advance(&mut self, axis: Axis) -> bool {
        let jump = super::at_once();
        let dt = self.clock.tick();
        let chosen = (self.cells.iter()).find_map(|(key, cell)| Some((key, cell, cell.chosen()?)));
        match chosen {
            Some((key, cell, color)) => {
                // One that is not seen any more does not send its ground.
                let known = (self.chosen.of.as_ref()).is_some_and(|of| self.cells.contains_key(of));
                self.chosen
                    .go(key, cell.span(axis), color, jump || !known, true);
            }
            None => self.chosen.drop_it(),
        }
        self.follow_pointer(axis, dt, jump);
        self.chosen.step(dt, jump);
        self.hover.step(dt, jump);
        if let Some(color) = self.color_here(axis) {
            self.hover.color = color;
        }
        let waiting = self.over.is_none() && self.waits > 0.0 && self.hover.is_shown();
        let moves = self.chosen.moves() | self.hover.moves() | waiting;
        if !moves {
            self.clock.stop();
        }
        moves
    }

    fn follow_pointer(&mut self, axis: Axis, dt: f32, jump: bool) {
        let target = (self.over.as_ref()).and_then(|over| Some((over, self.cells.get(over)?)));
        if let Some((key, cell)) = target
            && let Some(color) = cell.hover()
        {
            self.waits = PATIENCE;
            let span = cell.span(axis);
            // An item with a ground of its own takes no part: the highlight does
            // not go through it, it comes again behind it.
            let barred = self.hover.is_shown()
                && (self.cells.values())
                    .filter(|cell| cell.hover().is_none())
                    .any(|cell| cell.span(axis).is_between(self.hover.aim(), span));
            self.hover.go(key, span, color, jump || barred, jump);
            return;
        }
        self.waits -= dt;
        if self.over.is_some() {
            self.hover.drop_it();
        } else if jump || self.waits <= 0.0 {
            self.hover.hide();
        }
    }

    /// The colours of the items under the highlight, by how much of each it
    /// covers: the red of the close button comes with the button.
    fn color_here(&self, axis: Axis) -> Option<Rgba> {
        let (now, _) = self.hover.now()?;
        let mut covered = 0.0;
        let mut color = None;
        for cell in self.cells.values() {
            let Some(own) = cell.hover() else { continue };
            let span = cell.span(axis);
            let share = span.end.min(now.end) - span.start.max(now.start);
            if share > 0.0 {
                covered += share;
                color = Some(super::blend(color.unwrap_or(own), own, share / covered));
            }
        }
        color
    }
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let state = self.strip.state();
        let mut held = state.borrow_mut();
        self.id = Some(cx.entity_id());
        held.view = self.id;
        if held.advance(self.strip.axis) {
            next_frame(window, cx);
        }
        let face = (self.face.as_ref()).and_then(|face| face(held.over.as_deref()));
        div().size_full().relative().children(face)
    }
}

#[cfg(test)]
#[path = "glide_tests.rs"]
mod tests;
