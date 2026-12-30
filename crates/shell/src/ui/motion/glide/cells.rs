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
    /// Intersecting and rebuilding a fractional width can lose a bit at
    /// larger origins. A fully visible choice must still glide from there.
    /// Flush edges count as visible, including the last item of a strip.
    pub(super) fn uncut(item: Bounds<Pixels>, view: Bounds<Pixels>) -> bool {
        view.left() <= item.left()
            && view.top() <= item.top()
            && view.right() >= item.right()
            && view.bottom() >= item.bottom()
    }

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
    pub(super) companion: Option<SharedString>,
    pub(super) view: Option<EntityId>,
    pub(super) scale: f32,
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
        if self
            .companion
            .as_ref()
            .is_some_and(|key| !self.cells.contains_key(key))
        {
            self.companion = None;
        }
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
        let waiting = self.over.is_none()
            && self.companion.is_none()
            && self.waits > 0.0
            && self.hover.is_shown();
        let moves = self.chosen.moves() | self.hover.moves() | waiting;
        if !moves {
            self.clock.stop();
        }
        moves
    }

    fn follow_pointer(&mut self, axis: Axis, dt: f32, jump: bool) {
        let target = self
            .over
            .as_ref()
            .or(self.companion.as_ref())
            .and_then(|over| Some((over, self.cells.get(over)?)));
        if let Some((key, cell)) = target {
            self.waits = PATIENCE;
            // Chosen and opaque items have a position too. The pointer ground
            // travels through them, losing ink in proportion to overlap.
            let color = cell.hover().unwrap_or_default();
            self.hover.go(key, cell.span(axis), color, jump, jump);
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
        let mut masked = 0.0;
        let mut color = None;
        for cell in self.cells.values() {
            let span = cell.span(axis);
            let share = span.end.min(now.end) - span.start.max(now.start);
            if share > 0.0 {
                let Some(own) = cell.hover() else {
                    masked += share;
                    continue;
                };
                covered += share;
                color = Some(crate::ui::motion::blend(
                    color.unwrap_or(own),
                    own,
                    share / covered,
                ));
            }
        }
        let mut color = color.unwrap_or_else(|| {
            self.cells
                .values()
                .find_map(Cell::hover)
                .unwrap_or_default()
        });
        color.a *= (1.0 - masked / (now.end - now.start).max(1.0)).clamp(0.0, 1.0);
        Some(color)
    }

    pub(super) fn coverage(&self, key: &str, axis: Axis) -> f32 {
        let Some(cell) = self.cells.get(key) else {
            return 0.0;
        };
        let at = cell.span(axis);
        let share = |track: &Track| {
            let Some((now, _)) = track.now() else {
                return 0.0;
            };
            ((now.end.min(at.end) - now.start.max(at.start)) / (at.end - at.start).max(1.0))
                .clamp(0.0, 1.0)
                * track.opacity()
        };
        share(&self.hover).max(share(&self.chosen))
    }
}
