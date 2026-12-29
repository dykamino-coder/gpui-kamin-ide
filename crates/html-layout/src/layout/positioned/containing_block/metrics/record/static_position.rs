//! Статическая сторона inline overlay отделена от геометрии блочного щупа.

use crate::layout::positioned::containing_block::{LineBoxSlot, Spot, SpotCell, placed_bounds};
use gpui::{Bounds, FinalLayout, LayoutSpace, Pixels, Window, point};

pub(super) enum StaticPosition {
    Probe(SpotCell, Option<LineBoxSlot>),
    Inline { line: LineBoxSlot, rtl: bool },
}

type Resolved = (Bounds<Pixels>, Option<Bounds<Pixels>>, Option<LayoutSpace>);

impl StaticPosition {
    /// The place of the box `laid`, with the margin its layout used.
    pub(super) fn resolve(&self, laid: &FinalLayout, window: &Window) -> Option<Resolved> {
        let bounds = laid.normal;
        match self {
            Self::Probe(cell, line) => {
                let spot = cell.get();
                if spot.fixed_axes == (true, true) {
                    return Some((bounds, None, None));
                }
                let (mut spot, space) = match line {
                    Some(line) => line.normal.get()?.read(spot, window)?,
                    None => spot.normal(window)?,
                };
                // В normal geometry точечный RTL-щуп отмечает inline-start
                // гипотетической коробки: CSS2 §10.3.7 разрешает от него right.
                if spot.rtl && !spot.vertical && !spot.rotated && !spot.fixed_axes.0 {
                    spot.block_strut = true;
                }
                Some((
                    placed_bounds(bounds, laid.margin, spot),
                    spot.hole,
                    Some(space),
                ))
            }
            Self::Inline { line, rtl } => {
                let (spot, space) = line.normal.get()?.read(Spot::default(), window)?;
                let rect = spot.hole?;
                // CSS2 §10.3.7: inline-start принадлежит направлению родителя.
                // Это та же сторона, что у InlineStartHang, без paint translation.
                let x = if *rtl {
                    rect.size.width - bounds.size.width - laid.margin.right
                } else {
                    laid.margin.left
                };
                let origin = rect.origin + point(x, laid.margin.top);
                Some((
                    Bounds {
                        origin,
                        size: bounds.size,
                    },
                    Some(rect),
                    Some(space),
                ))
            }
        }
    }
}
