//! Pages, arrows, icons and hints move as one retained group. They return to
//! ordinary text and graphics at rest, including subpixel text on Windows.

use super::way::{Moving, Step, Way};
use super::{Clock, bloom, go};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, ElementId, GlobalElementId, InspectorElementId, LayoutId,
    Pixels, Window, div, px,
};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

/// `page` is the number of what `content` shows: a larger one lies to the right.
pub(crate) fn turning(
    id: &'static str,
    page: usize,
    radius: f32,
    content: impl IntoElement,
) -> Turning {
    turn(id, page, Way::Page { radius }, content)
}

pub(crate) fn appearing(id: &'static str, content: impl IntoElement) -> Turning {
    turn(id, 0, Way::Fade, content)
}

/// The arrow of something that is open or folded.
pub(crate) fn folding(id: &'static str, open: bool, arrow: impl IntoElement) -> Turning {
    turn(id, usize::from(open), Way::Fold, arrow)
}

/// An icon that changes to another one.
pub(crate) fn swapping(id: &'static str, which: usize, icon: impl IntoElement) -> Turning {
    turn(id, which, Way::Swap, icon)
}

fn turn(id: &'static str, page: usize, way: Way, content: impl IntoElement) -> Turning {
    Turning {
        id,
        page,
        way,
        fill: false,
        content: Some(content.into_any_element()),
    }
}

pub(crate) struct Turning {
    id: &'static str,
    page: usize,
    way: Way,
    fill: bool,
    content: Option<AnyElement>,
}

impl Turning {
    pub(crate) fn fill(mut self) -> Self {
        self.fill = true;
        self
    }
}

#[derive(Clone)]
struct State {
    page: Rc<Cell<usize>>,
    clock: Rc<RefCell<Clock>>,
    step: Rc<RefCell<Step>>,
    /// The frames of the movement are asked for.
    runs: Rc<Cell<bool>>,
}

impl State {
    fn new(page: usize, way: Way) -> Self {
        let step = Step {
            way,
            done: 1.0,
            side: 0.0,
            at: Bounds::default(),
            scale: 1.0,
        };
        Self {
            page: Rc::new(Cell::new(page)),
            clock: Rc::default(),
            step: Rc::new(RefCell::new(step)),
            runs: Rc::default(),
        }
    }

    /// One frame further; whether there is more to come.
    fn advance(&self) -> bool {
        let dt = self.clock.borrow_mut().tick();
        let mut step = self.step.borrow_mut();
        step.done = (step.done + dt / step.way.seconds()).min(1.0);
        step.done < 1.0
    }

    fn moves(&self) -> bool {
        self.step.borrow().done < 1.0
    }

    fn show(&self, page: usize) {
        let before = self.page.replace(page);
        if before == page {
            return;
        }
        self.clock.borrow_mut().stop();
        let still = super::large_at_once() || bloom::is_inside();
        let mut step = self.step.borrow_mut();
        step.side = if page > before { 1.0 } else { -1.0 };
        step.done = f32::from(still);
        if !still && step.way == Way::Fade {
            step.done = self.clock.borrow_mut().tick() / step.way.seconds();
        }
    }
}

pub(crate) struct Shown {
    state: State,
    content: AnyElement,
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
        let state = window.with_element_state(id.expect("has an id"), |state, _| {
            let initial = if self.way == Way::Fade { 1 } else { self.page };
            let state: State = state.unwrap_or_else(|| State::new(initial, self.way));
            (state.clone(), state)
        });
        state.show(self.page);
        let moves = state.moves();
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
            flex_grow: f32::from(self.fill),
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
            let mut step = shown.state.step.borrow_mut();
            (step.at, step.scale) = (at, window.scale_factor());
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
        let effect = Moving(shown.state.step.clone());
        window.paint_live_group(Rc::new(effect), |window| shown.content.paint(window, cx));
        motor.paint(window, cx);
    }
}

struct Motor {
    state: State,
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        if self.state.moves() && !self.state.runs.replace(true) {
            let state = self.state.clone();
            go(window, move |window| {
                if Rc::strong_count(&state.page) == 1 {
                    return false;
                }
                let more = state.advance();
                state.runs.set(more);
                if !more {
                    // It is painted once more, as itself.
                    window.refresh();
                }
                more
            });
        }
        div().size_full()
    }
}
