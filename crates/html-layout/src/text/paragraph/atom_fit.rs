//! Ширина атомарных строчных элементов по shrink-to-fit (CSS 2.1 §10.3.9,
//! §10.3.10, §17.5.2: `min(max(min-content, available), max-content)`).
//!
//! Атом раскладывается ДО замера абзаца, по max-content (`lay_atoms`): внутри
//! замера движок раскладки занят. Его доступная ширина — содержащий блок, то
//! есть ширина самого абзаца, а не остаток строки — известна только внутри
//! замера. Поэтому каждый атом, чей min-content уже max-content, хранит
//! независимую копию своего дерева раскладки (`LayoutMeasurement`): замер
//! меряет копию на ширине shrink-to-fit, а prepaint раскладывает настоящий
//! атом на той же ширине. Blink делает то же за один проход: атомарный
//! строчный элемент раскладывается с размером содержащего блока строки как
//! доступным (`inline_layout_algorithm.cc` → `LayoutAtomicInline`).

use super::*;
use crate::tolerance::COORD_EPS;
use gpui::{App, Window, px, size};
use std::cell::RefCell;
use std::rc::Rc;

test_pub_mod! {
    #[cfg(any(test, feature = "engine-test-support"))]
    mod check;
}
mod block_share;
mod memo;
mod refit;
use memo::{AtWidth, AtomMemo};

pub(super) struct FitAtom {
    /// Index into `atoms` / `atom_boxes`.
    k: usize,
    /// Spacer byte of the atom (`AtomBox::at`).
    at: usize,
    /// Baseline of the real max-content layout in this paragraph.
    base: f32,
    /// Downward shift of the atom in the wrapper row (`AtomBox::drop`).
    drop: f32,
    /// Measurements of the atom's subtree, shared with later frames.
    memo: Rc<AtomMemo>,
    inline: AtomInline,
    /// Copy of the atom tree for unseen widths, while the paragraph is measured:
    /// its prepaint drops it (`AtomFit::release`).
    snap: Option<gpui::LayoutMeasurement>,
}

/// Resolved atom geometry for one available width: (index, width, height,
/// baseline, downward shift in the wrapper row — AtomBox::drop).
#[test_pub]
pub(super) type Fitted = Vec<(usize, f32, f32, f32, f32)>;

#[derive(Default)]
pub(super) struct AtomFit {
    atoms: Vec<FitAtom>,
    cache: Vec<(gpui::AvailableSpace, Fitted)>,
}

/// The wrapper (`Paragraph::atoms`) is a baseline row whose only child is the
/// atom.
const ATOM_CHILD: usize = 0;

impl AtomFit {
    pub(super) fn is_empty(&self) -> bool {
        self.atoms.is_empty()
    }

    /// Atom geometry in a containing block of the width `space`.
    pub(super) fn fit(
        &mut self,
        space: gpui::AvailableSpace,
        window: &mut Window,
        cx: &mut App,
    ) -> Fitted {
        use gpui::AvailableSpace::{Definite, MaxContent, MinContent};
        let same = |kept: &gpui::AvailableSpace| match (*kept, space) {
            (Definite(a), Definite(b)) => {
                f32::from(a - b).abs() < crate::tolerance::TEXT_COORD_EPS
            }
            (a, b) => a == b,
        };
        if let Some((_, f)) = self.cache.iter().find(|(kept, _)| same(kept)) {
            return f.clone();
        }
        let avail = match space {
            Definite(w) => f32::from(w),
            MinContent => 0.0,
            MaxContent => f32::INFINITY,
        };
        let mut out = Vec::new();
        for a in self.atoms.iter_mut() {
            if let AtomInline::Block { shrink, min } = a.inline {
                out.extend(a.share(space, shrink, min, window, cx));
                continue;
            }
            let memo = &*a.memo;
            // `avail` at max-content or wider also gives `w` there.
            let w = avail.max(memo.min);
            if w >= memo.max - COORD_EPS {
                continue;
            }
            let Some((snap_h, snap_base)) = memo.snap else {
                continue;
            };
            let mut seen = memo.at_width.take();
            let (h, b) = match seen.iter().find(|m| m.space == w) {
                Some(m) => (m.height, m.base),
                None => {
                    let Some(snap) = a.snap.as_mut() else {
                        // A trial layout (`release`).
                        memo.at_width.set(seen);
                        continue;
                    };
                    snap.cap_child_outer_width(ATOM_CHILD, px(w));
                    let (s, b, _) = snap.measure(
                        size(
                            gpui::AvailableSpace::Definite(px(w)),
                            gpui::AvailableSpace::MaxContent,
                        ),
                        window,
                        cx,
                    );
                    let (h, b) = (f32::from(s.height), b.map(f32::from));
                    let at = AtWidth {
                        space: w,
                        width: w,
                        height: h,
                        base: b,
                    };
                    AtomMemo::remember(&mut seen, at);
                    (h, b)
                }
            };
            memo.at_width.set(seen);
            let base = match (b, snap_base) {
                (Some(b), Some(b0)) => a.base + (b - b0),
                _ => a.base + (h - snap_h),
            };
            out.push((a.k, w, h, base, a.drop));
        }
        self.cache.push((space, out.clone()));
        out
    }

    /// Atoms not at their max-content size when the containing block is `avail`
    /// wide: the shrink-to-fit ones with their width, the ones with percentages
    /// with `avail`. What `fit` measures, without measuring.
    fn widths(&self, avail: f32) -> Vec<(usize, f32, AtomInline)> {
        let narrowed = |a: &FitAtom| {
            if matches!(a.inline, AtomInline::Block { .. }) {
                return Some((a.k, avail, a.inline));
            }
            let w = avail.max(a.memo.min);
            (a.memo.snap.is_some() && w < a.memo.max - COORD_EPS).then_some((a.k, w, a.inline))
        };
        self.atoms.iter().filter_map(narrowed).collect()
    }

    /// Drop the copies of the atom trees: the paragraph is measured, and prepaint
    /// lays the real atoms out (Blink lays an atomic inline out once, in the line:
    /// `LayoutAtomicInline`; there is no second tree to keep).
    ///
    /// A later frame may measure the paragraph again, in the trial layout of a
    /// content record (`layout::reuse::content`). A width not seen before gets
    /// the max-content geometry there: the box of such a record has another
    /// size, and the frame check refuses it (`FlowReuse::validate_replays`).
    fn release(&mut self) {
        self.atoms.iter_mut().for_each(|a| drop(a.snap.take()));
    }
}

impl Paragraph {
    /// Collect the atoms whose width depends on the containing block. Called
    /// at the end of `lay_atoms`, while the layout engine is free.
    pub(super) fn prepare_atom_fit(&mut self, window: &mut Window, cx: &mut App) {
        let mut fit = AtomFit::default();
        if !self.vertical {
            for (k, slot) in self.atoms.iter().enumerate() {
                let (Some(root), Some(b)) = (slot.root.get(), self.atom_boxes.get(k).copied())
                else {
                    continue;
                };
                // A width fixed by style never shrinks to fit (§10.3.9): no
                // copy and no intrinsic measurement. Debug builds still
                // measure to check that min-content equals max-content.
                if slot.inline == AtomInline::Style && !cfg!(debug_assertions) {
                    continue;
                }
                let max = f32::from(window.layout_exact(root).1.width);
                let kept = window
                    .layout_memo(root)
                    .and_then(|m| m.downcast::<AtomMemo>().ok())
                    .filter(|m| m.max == max);
                let share = matches!(slot.inline, AtomInline::Block { .. });
                if kept.as_ref().is_some_and(|m| m.snap.is_none()) {
                    continue;
                }
                let mut snap = window.snapshot_layout_measurement(root);
                let memo = kept.unwrap_or_else(|| {
                    let memo = Rc::new(AtomMemo::measure(&mut snap, max, share, window, cx));
                    window.set_layout_memo(root, memo.clone());
                    memo
                });
                if memo.snap.is_none() {
                    continue;
                }
                debug_assert!(
                    slot.inline != AtomInline::Style,
                    "style-fixed atom width must not depend on the containing block: min {}, max {}",
                    memo.min, memo.max
                );
                fit.atoms.push(FitAtom {
                    k,
                    at: b.at,
                    base: b.base,
                    drop: b.drop,
                    memo,
                    inline: slot.inline,
                    snap: Some(snap),
                });
            }
        }
        self.atom_fit = Rc::new(RefCell::new(fit));
    }

    /// Put fitted atom sizes into the spacer advances and atom boxes.
    pub(super) fn apply_atom_fit(&mut self, fitted: &Fitted) {
        self.invalidate_prepared();
        let ats: Vec<(usize, usize)> = {
            let fit = self.atom_fit.borrow();
            fit.atoms.iter().map(|a| (a.k, a.at)).collect()
        };
        for &(k, w, h, base, drop) in fitted {
            let Some(&(_, at)) = ats.iter().find(|(i, _)| *i == k) else {
                continue;
            };
            if let Some(b) = self.atom_boxes.get_mut(k) {
                b.h = h;
                b.base = base;
                b.drop = drop;
            }
            let len = self.text[at..].chars().next().map_or(0, char::len_utf8);
            if let Some(span) = self
                .letter_spans
                .iter_mut()
                .find(|(r, _)| r.start == at && r.end == at + len)
            {
                span.1 = px(w);
            }
        }
    }
}
