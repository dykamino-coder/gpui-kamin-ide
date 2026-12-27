//! How a copy of a piece is painted in its column: under its slice, with the
//! fragment its painters read and the records its slots replay. One way for
//! the stack and for a box of the copy that its stacking context paints before
//! the stack (`coordinator::below`).

use crate::layout::cx::deferred::Deferred;
use crate::layout::fragment::paginate::watch::Watched;
use crate::layout::fragment::types::Frag;
use crate::layout::fragment::{effect_fragment, fragment_mask, gap_fragment};
use crate::layout::multicol::column_stack::ColumnStack;
use crate::layout::multicol::column_stack::oof::OwnRecords;
use crate::paint::coordinator::below::copy::{Content, InCopy};
use crate::tolerance::COORD_EPS;
use gpui::{App, Bounds, PaintSegmentId, Pixels, Point, Window, point, px, size};
use std::rc::Rc;

pub(in crate::layout::multicol::column_stack) struct CopyPaint {
    paint: Rc<Deferred>,
    records: Rc<OwnRecords>,
    /// The column whose records the slots replay; none for a repeated band.
    segment: Option<PaintSegmentId>,
    slice: Option<Slice>,
}

/// The slice of a piece that a break cut (css-break-3 §4).
pub(in crate::layout::multicol::column_stack) struct Slice {
    pub(in crate::layout::multicol::column_stack) clip: Bounds<Pixels>,
    /// The slice in a copy of a stack around this one: that one sets the
    /// bounds of the ink (`effect_fragment::active`).
    pub(in crate::layout::multicol::column_stack) nested: Bounds<Pixels>,
    pub(in crate::layout::multicol::column_stack) fragment: Option<Fragment>,
}

/// The fragment of a horizontal column.
pub(in crate::layout::multicol::column_stack) struct Fragment {
    bounds: Bounds<Pixels>,
    /// The column: a continued root replays under it and the slice.
    column: Option<Bounds<Pixels>>,
    /// Where the piece is cut, and the end of the gap decorations.
    cut: f32,
    end: f32,
    watched: Option<Rc<Watched>>,
}

impl ColumnStack {
    pub(in crate::layout::multicol::column_stack) fn copy_paint(
        &self,
        f: &Frag,
        slice: Option<Slice>,
    ) -> CopyPaint {
        CopyPaint {
            paint: self.paint.clone(),
            records: self.oof.records.clone(),
            segment: Some(PaintSegmentId(f.col as u64)),
            slice,
        }
    }

    /// The slice of the copy of `f` standing at `at` in its column.
    pub(super) fn copy_slice(
        &self,
        f: &Frag,
        plan: &[Frag],
        at: Point<Pixels>,
        (bounds, col_w): (Bounds<Pixels>, f32),
        window: &Window,
    ) -> Option<Slice> {
        let k = &self.children[f.kid];
        // Only a CUT child needs the mask. On a whole one it would clip the
        // overflow the box does not hide (`overflow-clip-004`,
        // `overflow-unsplittable-*`, `overflowing-block-003`).
        // The only piece, cut short in the truncated trailing margin
        // (`fill_pieces`: nothing but the margin is left past the break), is
        // a cut too: the box ends at the edge of the column.
        let tail_cut = f.from + f.h < k.h - COORD_EPS
            && k.cuts.iter().any(|&(_, nf)| nf >= k.h - COORD_EPS);
        let split = tail_cut || plan.iter().filter(|g| g.kid == f.kid).nth(1).is_some();
        // The mask belongs to `slice`. A `clone` fragment is complete: its
        // inner wrapper clips the content (`clone_fragment`), and its shadow
        // and outline must leave the column (`clone-009`).
        if !split || k.clone_dec.is_some() {
            return None;
        }
        // The cut runs across the BLOCK axis. Sideways a column does not clip:
        // css-multicol-1 §8.1 "content that extends outside column boxes visibly
        // overflows and is not clipped to the column box" (`column-rule-002`,
        // `relative-child-overflowing-column-gap`). The overhang is a window's width
        // (a stack of zero width has none of its own); an ancestor's mask clips further.
        let spill = Self::spill(bounds, window);
        // A table and a nested fragmentation set bounds of their own. The
        // measure of a size alone does not clip the shadow at an edge without
        // a break (css-break-3 §5.4; Blink BoxFragmentPainter::SidesToInclude).
        let flat = k.nested_cols || k.repeat.is_some() || k.slack.is_some();
        let (clip, continued) = self.piece_clip(f, at, (col_w, spill), plan, flat);
        let (nested, _) = self.piece_clip(f, at, (col_w, spill), plan, true);
        let line = if self.wraps() { f.col / self.count } else { 0 };
        let line_h = self.lines_plan.borrow().get(line).map_or(0.0, |l| l.1);
        let top = f32::from(at.y);
        let cut = top + f.h;
        let end = if continued && f.foot <= COORD_EPS {
            cut.max(top + line_h - f.y)
        } else {
            cut
        };
        Some(Slice {
            clip,
            nested,
            fragment: Some(Fragment {
                bounds: Bounds::new(at, size(px(col_w), px(f.h))),
                column: self.fragmentainer_band(f.col, bounds, spill),
                cut,
                end,
                watched: k.watched.clone(),
            }),
        })
    }

    /// The band of a repeated table section at `top` of the fragment at `at`.
    pub(super) fn band_paint(
        &self,
        at: Point<Pixels>,
        (top, h): (f32, f32),
        (bounds, col_w): (Bounds<Pixels>, f32),
        window: &Window,
    ) -> CopyPaint {
        let spill = Self::spill(bounds, window);
        let band = Bounds {
            origin: point(at.x - spill, at.y + px(top)),
            size: size(px(col_w) + spill + spill, px(h)),
        };
        CopyPaint {
            paint: self.paint.clone(),
            records: self.oof.records.clone(),
            segment: None,
            slice: Some(Slice {
                clip: band,
                nested: band,
                fragment: None,
            }),
        }
    }
}

impl CopyPaint {
    pub(in crate::layout::multicol::column_stack) fn paint(
        &self,
        content: Content<'_>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let records = self.records.bare();
        let mut copy = |window: &mut Window| match self.segment {
            Some(segment) => {
                crate::hooks::with_copy_segment(segment, records.as_ref(), window, |window| {
                    content(window, cx)
                })
            }
            None => content(window, cx),
        };
        let Some(slice) = &self.slice else {
            return copy(window);
        };
        let nested = effect_fragment::active(&self.paint);
        let clip = if nested { slice.nested } else { slice.clip };
        let scale = window.scale_factor();
        // The mask does the cut: the copy is painted in its whole height and
        // only the band of its column is seen (css-break-3 §4, `slice`).
        let mask = fragment_mask::snap(clip, scale);
        let Some(fragment) = &slice.fragment else {
            window.with_content_mask(Some(mask), copy);
            return;
        };
        let parent = window.content_mask();
        if let Some(watched) = &fragment.watched {
            watched.set_paint_outer(Some(parent));
        }
        // Continued roots replay under the column and the copy's own slice.
        let area = fragment.column.map(|column| {
            let area = fragment_mask::snap(column.union(&clip), scale);
            window.with_content_mask(Some(area), |window| window.content_mask())
        });
        window.with_content_mask(Some(mask), |window| {
            let gap = gap_fragment::Scope {
                parent,
                mask: window.content_mask(),
                start: f32::from(fragment.bounds.top()),
                cut: fragment.cut,
                end: fragment.end,
            };
            let effects = effect_fragment::Scope {
                parent,
                fragment: fragment.bounds,
                clip,
            };
            effect_fragment::with(&self.paint, Some(effects), || {
                gap_fragment::with(&self.paint, Some(gap), || match area {
                    Some(area) => crate::hooks::with_copy_area(area, window, |w| copy(w)),
                    None => copy(window),
                })
            });
        });
    }

    /// For a box that leaves the copy before the stack paints.
    pub(in crate::layout::multicol::column_stack) fn in_copy(self) -> InCopy {
        Rc::new(move |content, window, cx| {
            // A stack whose continued roots have no records paints nothing.
            if self.records.paint(window, cx).is_ok() {
                self.paint(content, window, cx);
            }
        })
    }
}
