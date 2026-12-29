//! The items of a strip, and where its two grounds are now.

use crate::ui::motion::Clock;
use crate::ui::motion::track::{Span, Track};
use gpui::{Bounds, EntityId, Pixels, Point, Rgba, SharedString};
use std::collections::HashMap;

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
pub(super) struct Cell {
    pub(super) bounds: Bounds<Pixels>,
    pub(super) ground: Ground,
    /// Drawn since the layer was drawn last.
    pub(super) seen: bool,
    /// No edge cuts it.
    pub(super) whole: bool,
}

impl Cell {
    pub(super) fn hover(&self) -> Option<Rgba> {
        match self.ground {
            Ground::Hover(color) => Some(color),
            _ => None,
        }
    }

    pub(super) fn chosen(&self) -> Option<Rgba> {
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
pub(super) struct State {
    pub(super) cells: HashMap<SharedString, Cell>,
    pub(super) over: Option<SharedString>,
    pub(super) view: Option<EntityId>,
    pub(super) hover: Track,
    pub(super) chosen: Track,
    waits: f32,
    clock: Clock,
    /// Something counts its frames (`motion::go`).
    pub(super) runs: bool,
}

impl State {
    /// The items of this frame are known.
    pub(super) fn settle(&mut self, mouse: Point<Pixels>) {
        self.cells.retain(|_, cell| std::mem::take(&mut cell.seen));
        let Some(over) = &self.over else { return };
        // The list went on under a resting pointer. The border of an item is no
        // part of `bounds`: over it the item is still what its listener named.
        let here = |(_, cell): &(&SharedString, &Cell)| cell.bounds.contains(&mouse);
        let next = self.cells.iter().find(here).map(|(key, _)| key.clone());
        if next.is_some() || !self.cells.contains_key(over) {
            self.over = next;
        }
    }

    /// Go on by one frame; whether another one is needed.
    pub(super) fn advance(&mut self, axis: Axis) -> bool {
        let jump = crate::ui::motion::at_once();
        let dt = self.clock.tick();
        let chosen = (self.cells.iter()).find_map(|(key, cell)| Some((key, cell, cell.chosen()?)));
        match chosen {
            Some((key, cell, color)) => {
                // One that is not seen any more does not send its ground; one that
                // is sends it from where it stands now.
                let from = (self.chosen.of.as_ref()).and_then(|of| self.cells.get(of));
                let from = from.filter(|cell| cell.whole).map(|cell| cell.span(axis));
                if let Some(from) = from {
                    self.chosen.stay(from);
                }
                let afresh = jump || from.is_none();
                self.chosen.go(key, cell.span(axis), color, afresh, true);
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
                color = Some(crate::ui::motion::blend(
                    color.unwrap_or(own),
                    own,
                    share / covered,
                ));
            }
        }
        color
    }
}
