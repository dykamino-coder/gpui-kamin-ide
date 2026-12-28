//! A sheet turns to another of its pages: the new one comes in from the side it
//! lies on. Like an opening window it is one kept group while it moves
//! (`Window::paint_live_group`) and an ordinary element at rest.

use super::{Clock, bloom, next_frame};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, ElementId, GlobalElementId, InspectorElementId, LayoutId,
    LiveEffect, LiveSample, Pixels, Point, ScaledPixels, TransformationMatrix, Window, div, point,
    px,
};
use std::cell::RefCell;
use std::rc::Rc;

/// From how far it comes, and for how long.
const WAY: f32 = 18.0;
const SECONDS: f32 = 0.19;

struct State {
    page: usize,
    /// From 0 to 1; at 1 it stands.
    done: f32,
    side: f32,
    clock: Clock,
    at: Bounds<Pixels>,
    scale: f32,
}

type Shared = Rc<RefCell<State>>;

impl State {
    fn moves(&self) -> bool {
        self.done < 1.0
    }

    /// What is left of the way.
    fn left(&self) -> f32 {
        (1.0 - self.done).powi(3)
    }
}

/// `page` is the number of what `content` shows: a larger one lies to the right.
pub(crate) fn turning(
    id: &'static str,
    page: usize,
    radius: f32,
    content: impl IntoElement,
) -> Turning {
    Turning {
        id,
        page,
        radius,
        content: Some(content.into_any_element()),
    }
}

pub(crate) struct Turning {
    id: &'static str,
    page: usize,
    radius: f32,
    content: Option<AnyElement>,
}

pub(crate) struct Shown {
    state: Shared,
    content: AnyElement,
    /// Only while it moves.
    motor: Option<AnyElement>,
}

impl IntoElement for Turning {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl gpui::Element for Turning {
    type RequestLayoutState = Shown;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        Some(self.id.into())
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Shown) {
        let page = self.page;
        let state = window.with_element_state(id.expect("has an id"), |state, _| {
            let state: Shared = state.unwrap_or_else(|| {
                Rc::new(RefCell::new(State {
                    page,
                    done: 1.0,
                    side: 0.0,
                    clock: Clock::default(),
                    at: Bounds::default(),
                    scale: 1.0,
                }))
            });
            (state.clone(), state)
        });
        let mut held = state.borrow_mut();
        if held.page != page {
            held.side = if page > held.page { 1.0 } else { -1.0 };
            held.page = page;
            held.clock.stop();
            // A window that is opening shows it with everything else.
            let still = super::at_once() || bloom::is_inside();
            held.done = if still { 1.0 } else { 0.0 };
        }
        let moves = held.moves();
        drop(held);
        let mut content = self.content.take().expect("laid out once");
        let mut motor = moves.then(|| {
            let state = state.clone();
            crate::ui::ticking::alone("turn", move || Motor { state }, |_| {})
                .absolute()
                .size(px(1.0))
                .into_any_element()
        });
        let inner = bloom::together(moves, || content.request_layout(window, cx));
        let children = std::iter::once(inner)
            .chain(motor.as_mut().map(|motor| motor.request_layout(window, cx)))
            .collect::<Vec<_>>();
        let style = gpui::Style {
            display: gpui::Display::Flex,
            flex_direction: gpui::FlexDirection::Column,
            min_size: gpui::Size {
                width: px(0.0).into(),
                height: px(0.0).into(),
            },
            ..Default::default()
        };
        let layout = window.request_layout(style, children, cx);
        let shown = Shown {
            state,
            content,
            motor,
        };
        (layout, shown)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        at: Bounds<Pixels>,
        shown: &mut Shown,
        window: &mut Window,
        cx: &mut App,
    ) {
        {
            let mut state = shown.state.borrow_mut();
            (state.at, state.scale) = (at, window.scale_factor());
        }
        if let Some(motor) = &mut shown.motor {
            motor.prepaint(window, cx);
        }
        let moves = shown.motor.is_some();
        bloom::together(moves, || shown.content.prepaint(window, cx));
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        shown: &mut Shown,
        (): &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let Some(motor) = &mut shown.motor else {
            return shown.content.paint(window, cx);
        };
        let effect = Moving {
            state: shown.state.clone(),
            radius: self.radius,
        };
        window.paint_live_group(Rc::new(effect), |window| shown.content.paint(window, cx));
        motor.paint(window, cx);
    }
}

struct Moving {
    state: Shared,
    radius: f32,
}

impl LiveEffect for Moving {
    fn sample(&self, _: &App) -> LiveSample {
        let state = self.state.borrow();
        let left = state.left();
        let mut transform = TransformationMatrix::unit();
        transform.translation = [WAY * state.side * left * state.scale, 0.0];
        LiveSample {
            opacity: 1.0 - left,
            transform,
            running: false,
        }
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let way: Point<ScaledPixels> = point(px(WAY), px(0.0)).scale(self.state.borrow().scale);
        let moved = |by: Point<ScaledPixels>| Bounds::new(ink.origin + by, ink.size);
        let back = point(ScaledPixels(-way.x.0), way.y);
        Some(moved(way).union(&moved(back)))
    }

    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        let state = self.state.borrow();
        let radius = px(self.radius).scale(state.scale);
        Some((state.at.scale(state.scale), radius))
    }
}

struct Motor {
    state: Shared,
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut state = self.state.borrow_mut();
        if state.moves() {
            let dt = state.clock.tick();
            state.done = (state.done + dt / SECONDS).min(1.0);
            if state.moves() {
                next_frame(window, cx);
            } else {
                // It is painted once more, as itself.
                window.on_next_frame(|window, _| window.refresh());
            }
        }
        div().size_full()
    }
}
