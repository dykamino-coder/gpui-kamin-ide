//! Prepaint records uncropped text geometry in the canonical fragment output.

use super::Paragraph;
use crate::text::paragraph::{Align, Edge, geometry::line_offset};
use gpui::{Bounds, Pixels, Window, point, px, size};

impl Paragraph {
    pub(crate) fn publish_layout_text(&mut self, physical: Bounds<Pixels>, window: &mut Window) {
        let Some(output_cell) = self.layout_flow.as_ref().and_then(|node| node.text.clone()) else {
            return;
        };
        let segs = self.measure(window);
        let pads = self.line_padding();
        let scale = window.scale_factor().max(0.01);
        let physical = self.vertical_paint_bounds(physical, self.vertical_layout_origin, scale);
        let matrix = self
            .vertical
            .then(|| self.vertical_transform(physical, scale));
        let bounds = Bounds {
            origin: physical.origin,
            size: if self.vertical {
                size(physical.size.height, physical.size.width)
            } else {
                size(physical.size.width + self.width_nudge, physical.size.height)
            },
        };
        let map = |rect: Bounds<Pixels>| match matrix {
            None => rect,
            Some(matrix) => {
                let convert = |p: gpui::Point<Pixels>| {
                    let p = matrix.apply(point(p.x * scale, p.y * scale));
                    point(p.x / scale, p.y / scale)
                };
                let a = convert(rect.origin);
                let b = convert(rect.origin + point(rect.size.width, rect.size.height));
                Bounds::new(
                    point(a.x.min(b.x), a.y.min(b.y)),
                    size((a.x - b.x).abs(), (a.y - b.y).abs()),
                )
            }
        };
        let bleed = self.layout_ink_bleed(&segs, &pads, window);
        let line_step = |i: usize| {
            let (a, b) = pads.get(i).copied().unwrap_or_default();
            self.line_height + px(a + b)
        };
        let mut y = bounds.origin.y + px(self.reversed_offset(self.lines.len(), &line_step));
        let published_text: &std::cell::RefCell<crate::layout::fragment::flow::TextOutput> =
            &output_cell;
        let mut output = published_text.borrow_mut();
        let crate::layout::fragment::flow::TextOutput {
            spans,
            lines,
            inline,
            ink,
        } = &mut *output;
        lines.clear();
        inline.clear();
        *ink = None;
        for (i, line) in self.lines.iter().enumerate() {
            let top = y + px(pads.get(i).copied().unwrap_or_default().0);
            let free = bounds.size.width - line.width - line.indent - px(self.flow_cut(i).1);
            let align = self.line_align(i, line);
            let range = line.range.start
                ..line.range.start + self.text[line.range.clone()].trim_end_matches('\n').len();
            let expansion = if align == Align::Justify {
                free.max(px(0.))
            } else {
                px(0.)
            };
            let (_, runs, step, absorbed, from) = self.prepare_words(&range, &segs, expansion);
            let logical = |at| {
                self.x_at(&segs, at, Edge::Start) - from
                    + step * self.justify_opps(&range, at).saturating_sub(absorbed) as f32
            };
            let placed = self.place_visual(&runs, &logical);
            let expanded = step
                * self
                    .justify_opps(&range, range.end)
                    .saturating_sub(absorbed) as f32;
            let hang = self.hang_first(line.range.start);
            let shift = self.span(&segs, line.range.start, line.range.start + hang);
            let start = bounds.origin.x
                + if align == Align::Justify {
                    px(0.)
                } else {
                    line_offset(align, self.wrap.rtl, free)
                }
                + if self.wrap.rtl { px(0.) } else { line.indent }
                - shift
                + px(self.flow_cut(i).0);
            let row = Bounds::new(
                point(start, top),
                size(line.width + expanded, self.line_height),
            );
            lines.push((line.range.clone(), map(row)));
            let row_ink = map(Bounds::new(
                point(row.origin.x - bleed, top - bleed),
                size(row.size.width + bleed * 2., row.size.height + bleed * 2.),
            ));
            *ink = Some(ink.map_or(row_ink, |old| old.union(&row_ink)));
            for (range, node) in spans.iter() {
                let a = range.start.max(line.range.start);
                let b = range.end.min(
                    line.range.start + self.text[line.range.clone()].trim_end_matches('\n').len(),
                );
                if a >= b {
                    continue;
                }
                let (left, right) = if !placed.is_empty() {
                    let mut left = px(f32::INFINITY);
                    let mut right = px(f32::NEG_INFINITY);
                    for &(s, e, rtl, x) in &placed {
                        let (a, b) = (a.max(s), b.min(e));
                        if a < b {
                            let lo = if rtl {
                                logical(e) - logical(b)
                            } else {
                                logical(a) - logical(s)
                            };
                            left = left.min(x + lo);
                            right = right.max(x + lo + logical(b) - logical(a));
                        }
                    }
                    (left, right)
                } else if self.wrap.rtl && step == px(0.) {
                    self.visual_extent_rtl(&segs, a, b, line)
                } else if self.wrap.rtl {
                    (
                        line.width + expansion - logical(b),
                        line.width + expansion - logical(a),
                    )
                } else {
                    (logical(a), logical(b))
                };
                let (rx, ry) = self
                    .prepared()
                    .relatives
                    .first(a)
                    .map_or((0., 0.), |i| self.rel_spans[i].1);
                let dy = self
                    .prepared()
                    .shifts
                    .first(a)
                    .map_or(px(0.), |i| self.shift_spans[i].1);
                inline.push((
                    *node,
                    map(Bounds::new(
                        point(start + left + px(rx), top + px(ry) + dy),
                        size((right - left).max(px(0.)), self.line_height),
                    )),
                ));
            }
            if self.lines_reversed {
                y -= line_step(i + 1);
            } else {
                y += line_step(i);
            }
        }
    }
}
