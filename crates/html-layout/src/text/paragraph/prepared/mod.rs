//! Подготовленные данные одной ревизии абзаца: границы прогонов, индексы
//! стилей, разрешённые уровни bidi и неизменная часть ключей замера.

mod bidi;
mod boxes;
mod intervals;
mod justification;
mod kept;
pub(super) mod paint_runs;
mod positions;
mod runs;
#[cfg(test)]
mod tests;
pub(super) mod visual_order;

use super::Paragraph;
use bidi::ResolvedBidi;
use intervals::Intervals;
use std::{cell::OnceCell, ops::Range};
use unicode_bidi::Level;

pub(super) struct Prepared {
    pub(super) run_ends: Vec<usize>,
    pub(super) box_index: boxes::Boxes,
    pub(super) has_bands: bool,
    pub(super) has_metric_overrides: bool,
    pub(super) letters: Intervals,
    pub(super) words: Intervals,
    pub(super) shifts: Intervals,
    pub(super) boxes: Intervals,
    pub(super) edges: Intervals,
    pub(super) relatives: Intervals,
    pub(super) run_edges: Vec<Option<(usize, usize)>>,
    pub(super) cuts: Vec<usize>,
    pub(super) box_edges: Vec<usize>,
    pub(super) decorations: Intervals,
    pub(super) emphases: Intervals,
    pub(super) line_heights: Intervals,
    pub(super) atoms: Intervals,
    pub(super) measure_key: OnceCell<u64>,
    pub(super) split_key: OnceCell<u64>,
    pub(super) joined: OnceCell<bool>,
    /// Justification opportunities: only justified lines and text-fit read
    /// them, so other paragraphs never scan their graphemes.
    justification: OnceCell<justification::Opportunities>,
    /// Soft and forced break opportunities (`opportunities_with_fallback`),
    /// packed as `offset << 1 | mandatory`.
    pub(super) stops: OnceCell<Box<[u32]>>,
    // Уровни UAX9 нужны только абзацам с переупорядочиванием: место под
    // них занимает лишь разрешённый вариант.
    bidi: OnceCell<Box<ResolvedBidi>>,
    rtl_bidi: OnceCell<Box<ResolvedBidi>>,
    neutral_bidi: OnceCell<Box<(String, ResolvedBidi)>>,
}

impl Prepared {
    fn new(p: &Paragraph) -> Self {
        let mut at = 0;
        let run_ends: Vec<_> = p
            .runs
            .iter()
            .map(|r| {
                at += r.len;
                at
            })
            .collect();
        let mut cuts = Vec::new();
        for (range, _) in &p.letter_spans {
            if p.text[range.clone()].chars().nth(1).is_some()
                || p.spacers.binary_search(&range.start).is_ok()
            {
                cuts.push(range.start);
            }
            cuts.push(range.end);
        }
        cuts.extend(p.shift_spans.iter().flat_map(|s| [s.0.start, s.0.end]));
        cuts.extend(p.rel_spans.iter().flat_map(|s| [s.0.start, s.0.end]));
        cuts.extend(p.edge_spans.iter().flat_map(|s| [s.0.start, s.0.end]));
        cuts.sort_unstable();
        cuts.dedup();
        let mut box_edges: Vec<_> = p
            .spacers
            .iter()
            .flat_map(|p| [*p, *p + crate::text::inline::SPACER.len()])
            .chain(p.box_extents.iter().flat_map(|b| [b.1, b.2]))
            .collect();
        box_edges.sort_unstable();
        box_edges.dedup();
        Self {
            justification: OnceCell::new(),
            stops: OnceCell::new(),
            run_edges: Self::run_edges(p, &run_ends),
            box_index: boxes::Boxes::new(p),
            has_bands: p.runs.iter().any(|r| r.background_color.is_some()),
            has_metric_overrides: p
                .runs
                .iter()
                .any(|r| crate::text::fonts::metric_overrides::has_overrides(&r.font)),
            run_ends,
            cuts,
            box_edges,
            relatives: Intervals::new(p.rel_spans.iter().map(|s| s.0.clone())),
            letters: Intervals::new(p.letter_spans.iter().map(|s| s.0.clone())),
            words: Intervals::new(p.word_spans.iter().map(|s| s.0.clone())),
            shifts: Intervals::new(p.shift_spans.iter().map(|s| s.0.clone())),
            boxes: Intervals::new(p.box_spans.iter().map(|s| s.0.clone())),
            edges: Intervals::new(p.edge_spans.iter().map(|s| s.0.clone())),
            decorations: Intervals::new(p.decor_spans.iter().map(|s| s.range.clone())),
            emphases: Intervals::new(p.emph_spans.iter().map(|s| s.range.clone())),
            line_heights: Intervals::new(p.lh_spans.iter().map(|s| s.0.clone())),
            atoms: Intervals::new(p.atom_boxes.iter().map(|b| b.at..b.at + 1)),
            measure_key: OnceCell::new(),
            split_key: OnceCell::new(),
            joined: OnceCell::new(),
            bidi: OnceCell::new(),
            rtl_bidi: OnceCell::new(),
            neutral_bidi: OnceCell::new(),
        }
    }
    fn run_edges(p: &Paragraph, ends: &[usize]) -> Vec<Option<(usize, usize)>> {
        use std::{cmp::Reverse, collections::BinaryHeap};
        let mut edges: Vec<_> = p.edge_spans.iter().map(|s| &s.0).collect();
        edges.sort_unstable_by_key(|r| r.start);
        let mut by_end = BinaryHeap::new();
        let mut by_start = BinaryHeap::new();
        let mut next = 0;
        ends.iter()
            .zip(&p.runs)
            .map(|(&end, run)| {
                let start = end - run.len;
                while let Some(r) = edges.get(next).filter(|r| r.start <= start) {
                    by_end.push(Reverse((r.end, r.start)));
                    by_start.push((r.start, r.end));
                    next += 1;
                }
                while by_end
                    .peek()
                    .is_some_and(|r: &Reverse<(usize, usize)>| r.0.0 < end)
                {
                    by_end.pop();
                }
                while by_start.peek().is_some_and(|r: &(usize, usize)| r.1 < end) {
                    by_start.pop();
                }
                by_start
                    .peek()
                    .zip(by_end.peek())
                    .map(|(a, b)| (a.0, b.0.0))
            })
            .collect()
    }
}

/// The paragraph's preparation and the hash of its text. The text never
/// changes after construction, so its hash outlives every invalidation and
/// content keys (`measure_key`, break opportunities) hash 8 bytes instead of
/// the whole text again after each phase.
#[derive(Default)]
pub(crate) struct Slot {
    prepared: OnceCell<Box<Prepared>>,
    text_hash: OnceCell<u64>,
}

impl Slot {
    /// A copy of a paragraph's text (layout probe) takes its known hash.
    pub(crate) fn seed_text_hash(&self, hash: u64) {
        let _ = self.text_hash.set(hash);
    }
}

impl Paragraph {
    pub(super) fn prepared(&self) -> &Prepared {
        self.prepared
            .prepared
            .get_or_init(|| Box::new(Prepared::new(self)))
    }

    pub(super) fn invalidate_prepared(&mut self) {
        self.prepared.prepared.take();
    }

    /// New decorated runs (`restyle_decorations`): only their index is
    /// prepared again.
    pub(super) fn refresh_decorations(&mut self) {
        if let Some(p) = self.prepared.prepared.get_mut() {
            p.decorations = Intervals::new(self.decor_spans.iter().map(|s| s.range.clone()));
        }
    }

    pub(super) fn text_hash(&self) -> u64 {
        *self.prepared.text_hash.get_or_init(|| {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            self.text.hash(&mut h);
            h.finish()
        })
    }

    pub(super) fn justification(&self) -> &justification::Opportunities {
        self.prepared()
            .justification
            .get_or_init(|| justification::Opportunities::new(self))
    }

    pub(super) fn run_indices(&self, range: &Range<usize>) -> Range<usize> {
        let ends = &self.prepared().run_ends;
        let start = ends.partition_point(|&end| end <= range.start);
        let end = ends
            .partition_point(|&end| end < range.end)
            .saturating_add(1)
            .min(ends.len());
        start..end.max(start)
    }

    pub(super) fn resolved_rtl_visual(&self, range: &Range<usize>) -> Option<bidi::VisualRuns> {
        self.prepared()
            .rtl_bidi
            .get_or_init(|| Box::new(ResolvedBidi::new(&self.text, Some(Level::rtl()))))
            .visual(&self.text, range)
    }

    pub(super) fn resolved_visual(
        &self,
        range: &Range<usize>,
        neutral: bool,
    ) -> Option<bidi::VisualRuns> {
        let forced = if self.plaintext.is_some() && (!neutral || !self.wrap.rtl) {
            None
        } else {
            Some(if self.wrap.rtl {
                Level::rtl()
            } else {
                Level::ltr()
            })
        };
        let prepared = self.prepared();
        if neutral {
            let (text, bidi) = &**prepared.neutral_bidi.get_or_init(|| {
                let mut text = self.text.to_string();
                for &at in &self.spacers {
                    if text.get(at..at + 3) == Some("\u{feff}") {
                        text.replace_range(at..at + 3, "\u{fffc}");
                    }
                }
                let bidi = ResolvedBidi::new(&text, forced);
                Box::new((text, bidi))
            });
            bidi.visual(text, range)
        } else {
            prepared
                .bidi
                .get_or_init(|| Box::new(ResolvedBidi::new(&self.text, forced)))
                .visual(&self.text, range)
        }
    }
}
