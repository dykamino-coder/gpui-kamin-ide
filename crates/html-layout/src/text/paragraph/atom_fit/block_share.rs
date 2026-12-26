//! Atoms with percentages (`AtomInline::Block`): a size, margin or padding of
//! the atom is a share of the width of its containing block, that is of the
//! paragraph, which is known only while the paragraph is measured. As in
//! Blink, which lays an atomic inline out with the percentage basis of its
//! line's container (`LayoutAtomicInline`).

use super::memo::{AtWidth, AtomMemo};
use super::{ATOM_CHILD, FitAtom};
use crate::tolerance::COORD_EPS;
use gpui::{AnyElement, App, AvailableSpace, LayoutId, Window, px, size};

/// An atom under its wrapper row.
pub(super) enum ShareTree<'a> {
    /// The atom of the frame.
    Frame(&'a mut AnyElement, LayoutId),
    /// A copy, with the size and baseline of its last layout.
    Copy(&'a mut gpui::LayoutMeasurement, (f32, f32, Option<f32>)),
}

impl ShareTree<'_> {
    /// Lays the row out; the margin-box width of the atom.
    fn lay(&mut self, width: AvailableSpace, window: &mut Window, cx: &mut App) -> f32 {
        let space = size(width, AvailableSpace::MaxContent);
        match self {
            Self::Frame(el, root) => {
                el.layout_as_root(space, window, cx);
                window.layout_exact(*root).1.width.into()
            }
            Self::Copy(snap, last) => {
                let (s, base, _) = snap.measure(space, window, cx);
                *last = (s.width.into(), s.height.into(), base.map(f32::from));
                last.0
            }
        }
    }

    /// Lays the atom out in a containing block `basis` wide; its width.
    pub(super) fn lay_share(
        &mut self,
        basis: f32,
        shrink: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> f32 {
        match self {
            Self::Frame(_, root) => {
                window.resolve_layout_child_percentages(*root, ATOM_CHILD, px(basis))
            }
            Self::Copy(snap, _) => snap.resolve_child_percentages(ATOM_CHILD, px(basis)),
        };
        // An element is laid out again only in another space than the last.
        let width = self.lay(AvailableSpace::Definite(px(basis)), window, cx);
        // CSS 2 section 10.3.9: min(max(min-content, available), max-content).
        if !shrink || width <= basis + COORD_EPS {
            return width;
        }
        let cap = px(basis.max(self.lay(AvailableSpace::MinContent, window, cx)));
        match self {
            Self::Frame(_, root) => window.cap_layout_child_outer_width(*root, ATOM_CHILD, cap),
            Self::Copy(snap, _) => snap.cap_child_outer_width(ATOM_CHILD, cap),
        };
        self.lay(AvailableSpace::Definite(cap), window, cx)
    }
}

impl FitAtom {
    /// Geometry of an atom with percentages (`Fitted`); `None`: its max-content
    /// layout, where a percentage has no basis (css-sizing-3 section 5.2.1).
    pub(super) fn share(
        &mut self,
        space: AvailableSpace,
        shrink: bool,
        min: Option<f32>,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<(usize, f32, f32, f32, f32)> {
        let memo = &*self.memo;
        let (natural_h, natural_base) = memo.snap?;
        let basis = match space {
            AvailableSpace::MaxContent => return None,
            AvailableSpace::MinContent => {
                let w = min.unwrap_or(memo.min).min(memo.max);
                return Some((self.k, w, natural_h, self.base, self.drop));
            }
            AvailableSpace::Definite(w) => f32::from(w),
        };
        let mut seen = memo.at_width.take();
        let at = seen.iter().find(|m| m.space == basis).copied();
        let at = at.or_else(|| {
            let Some(snap) = self.snap.as_mut() else {
                debug_assert!(false, "atom measured at a new width after prepaint");
                return None;
            };
            let mut copy = ShareTree::Copy(snap, Default::default());
            copy.lay_share(basis, shrink, window, cx);
            let ShareTree::Copy(_, (width, height, base)) = copy else {
                return None;
            };
            let at = AtWidth {
                space: basis,
                width,
                height,
                base,
            };
            AtomMemo::remember(&mut seen, at);
            Some(at)
        });
        memo.at_width.set(seen);
        let at = at?;
        let base = match (at.base, natural_base) {
            (Some(b), Some(b0)) => self.base + (b - b0),
            _ => self.base + (at.height - natural_h),
        };
        Some((self.k, at.width, at.height, base, self.drop))
    }
}
