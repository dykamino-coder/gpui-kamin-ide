//! Hit testing of the inline boxes of a paragraph by their line fragments
//! (CSS 2.1 §9.4.2; Blink `NGBoxFragmentPainter::HitTestLineBoxFragment`,
//! Gecko `nsLineBox` frames): an inline box has no box of its own in the
//! layout tree, so the paragraph records one hit entry whose refinement
//! (`gpui::InlineHit`) names the box of the fragment under a point. A piece
//! of text names its innermost box (`text::inline::pointer_spans`), the
//! block's own text the block. Fragments are placed as the paint places a
//! line: its alignment offset, first-line indent and hanging start, the
//! advance of the text before the span, the row of a reversed paragraph. A
//! vertical paragraph paints flat under its matrix (`painting`), and its
//! entry is recorded under that matrix: the query maps a point to the
//! paragraph's inline axis through its inverse.

use crate::text::paragraph::*;
use gpui::{Bounds, CursorStyle, Pixels, Point, Window, point, px, size};

/// The inline boxes of a paragraph's text: in text order, the byte range of
/// the text each node key names, and the cursor its style asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct PointerTargets {
    pub spans: Vec<(std::ops::Range<usize>, u64, Option<CursorStyle>)>,
}

/// The fragments of one painted paragraph (`gpui::InlineHit`).
struct Fragments(Vec<(Bounds<Pixels>, u64, Option<CursorStyle>)>);

impl gpui::InlineHit for Fragments {
    fn target_at(&self, local: Point<Pixels>) -> Option<(u64, Option<CursorStyle>)> {
        self.0
            .iter()
            .rev()
            .find(|(rect, _, _)| rect.contains(&local))
            .map(|&(_, key, cursor)| (key, cursor))
    }
}

impl Paragraph {
    /// Hit-test the line fragments of the paragraph's text.
    pub fn pointer_targets(mut self, targets: Option<PointerTargets>) -> Self {
        self.pointer_targets = targets
            .filter(|t| !t.spans.is_empty())
            .map(std::rc::Rc::new);
        self
    }

    /// Record the hit entry of the line fragments (`paint_flat`, with its
    /// bounds, segments and line steps).
    pub(super) fn record_pointer_targets(
        &self,
        bounds: Bounds<Pixels>,
        segs: &[crate::text::paragraph::justify::Seg],
        step: &dyn Fn(usize) -> Pixels,
        above: &dyn Fn(usize) -> Pixels,
        window: &mut Window,
    ) {
        let Some(targets) = self.pointer_targets.clone() else {
            return;
        };
        if window.hit_space() == 0 {
            return;
        }
        let spans = &targets.spans;
        let mut frags = Vec::new();
        let mut rev_off = self.reversed_offset(self.lines.len(), step);
        let mut y = bounds.origin.y
            + if self.lines_reversed {
                px(rev_off)
            } else {
                px(0.)
            };
        let mut s = 0;
        for (i, line) in self.lines.iter().enumerate() {
            let top = y + above(i);
            if self.lines_reversed {
                rev_off -= f32::from(step(i + 1));
                y = bounds.origin.y + px(rev_off);
            } else {
                y += step(i);
            }
            let free = bounds.size.width - line.width - line.indent - px(self.flow_cut(i).1);
            let hang = self.hang_first(line.range.start);
            let shift = self.span(segs, line.range.start, line.range.start + hang);
            let lead = if self.wrap.rtl { px(0.) } else { line.indent } - shift;
            let start = bounds.origin.x
                + line_offset(self.line_align(i, line), self.wrap.rtl, free)
                + lead
                + px(self.flow_cut(i).0);
            while s < spans.len() && spans[s].0.end <= line.range.start {
                s += 1;
            }
            let mut k = s;
            while k < spans.len() && spans[k].0.start < line.range.end {
                let (range, key, cursor) = (&spans[k].0, spans[k].1, spans[k].2);
                let (a, to) = (
                    range.start.max(line.range.start),
                    range.end.min(line.range.end),
                );
                if to > a {
                    let x = start + self.span(segs, line.range.start, a);
                    let w = self.span(segs, a, to);
                    frags.push((
                        Bounds::new(point(x, top), size(w, self.line_height)),
                        key,
                        cursor,
                    ));
                }
                k += 1;
            }
        }
        let Some(area) = frags.iter().map(|f| f.0).reduce(|a, b| a.union(&b)) else {
            return;
        };
        let key = frags[0].1;
        window.record_inline_hit(key, area, None, std::rc::Rc::new(Fragments(frags)));
    }
}
