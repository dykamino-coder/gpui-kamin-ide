//! StyledText publishes its shaped lines through the same fragment output as native text.

use super::{FlowNode, FlowOutputs, Paragraph, Piece, Rc, text_node};
use crate::hooks::{IntoHooked, Wrap};
use gpui::{
    AnyElement, App, Bounds, IntoElement, LayoutId, Pixels, StyledText, TextAlign, TextLayout,
    Window, point, px, size,
};

impl Paragraph {
    pub fn document_styled_text(
        text: StyledText,
        pieces: &[Piece],
        opts: &crate::layout::options::RenderOpts,
    ) -> AnyElement {
        if !gpui::document_layout_naming() {
            return text.into_any_element();
        }
        StyledOutput {
            layout: text.layout().clone(),
            child: text.into_any_element(),
            node: text_node(pieces, opts),
            align: TextAlign::Left,
        }
        .hooked()
    }
}

struct StyledOutput {
    child: AnyElement,
    layout: TextLayout,
    node: FlowNode,
    align: TextAlign,
}

impl Wrap for StyledOutput {
    fn paint_boundary(&self) -> bool {
        false
    }
    fn dispatch_node(&self) -> bool {
        false
    }
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        self.align = window.text_style().text_align;
        let id = self.child.request_layout(window, cx);
        window.set_leaf_outputs(
            id,
            Rc::new(FlowOutputs::new(
                Some(self.node.clone()),
                Some(Rc::new(self.layout.clone())),
            )),
        );
        id
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child.prepaint(window, cx);
        let published_text: &std::cell::RefCell<crate::layout::fragment::flow::TextOutput> =
            self.node.text.as_ref().unwrap();
        let mut output = published_text.borrow_mut();
        output.lines.clear();
        output.inline.clear();
        output.ink = None;
        let super::TextOutput {
            spans,
            metrics,
            lines,
            inline,
            ink,
        } = &mut *output;
        let bounds = self.layout.bounds();
        let height = self.layout.line_height();
        let mut y = bounds.origin.y;
        let mut base = 0;
        for line in self.layout.line_layouts() {
            let shaped = &line.unwrapped_layout;
            let mut bleed = height + px(64.);
            for run in &shaped.runs {
                let font_size = if run.font_size > px(0.) {
                    run.font_size
                } else {
                    shaped.font_size
                };
                let font = window.text_system().bounding_box(run.font_id, font_size);
                bleed = bleed.max(
                    font.origin.x.abs() + font.origin.y.abs() + font.size.width + font.size.height,
                );
            }
            let ends = line
                .wrap_boundaries
                .iter()
                .map(|boundary| {
                    let glyph = &shaped.runs[boundary.run_ix].glyphs[boundary.glyph_ix];
                    (glyph.index, glyph.position.x)
                })
                .chain([(line.len(), shaped.width)]);
            let (mut start, mut x) = (0, px(0.));
            for (end, end_x) in ends {
                let width = end_x - x;
                let offset = match self.align {
                    TextAlign::Center => (bounds.size.width - width) / 2.,
                    TextAlign::Right => bounds.size.width - width,
                    _ => px(0.),
                };
                let row = Bounds::new(point(bounds.origin.x + offset, y), size(width, height));
                lines.push((base + start..base + end, row));
                let row_ink = Bounds::new(
                    row.origin - point(bleed, bleed),
                    size(width + bleed * 2., height + bleed * 2.),
                );
                *ink = Some(ink.map_or(row_ink, |old| old.union(&row_ink)));
                for ((range, node), metrics) in spans.iter().zip(metrics.iter()) {
                    let a = range.start.max(base + start);
                    let b = range.end.min(base + end);
                    if a < b
                        || range.is_empty()
                            && range.start >= base + start
                            && range.start <= base + end
                    {
                        let left = shaped.x_for_index(a - base) - x;
                        let right = shaped.x_for_index(b - base) - x;
                        inline.push((
                            *node,
                            Bounds::new(
                                row.origin
                                    + point(
                                        left.min(right)
                                            - px(if a == range.start {
                                                metrics.edges[3]
                                            } else {
                                                0.
                                            }),
                                        (height - shaped.ascent - shaped.descent) / 2.
                                            + shaped.ascent
                                            - px(metrics.ascent + metrics.edges[0]),
                                    ),
                                size(
                                    (right - left).abs()
                                        + px(if a == range.start {
                                            metrics.edges[3]
                                        } else {
                                            0.
                                        })
                                        + px(if b == range.end { metrics.edges[1] } else { 0. }),
                                    px(metrics.ascent
                                        + metrics.descent
                                        + metrics.edges[0]
                                        + metrics.edges[2]),
                                ),
                            ),
                        ));
                    }
                }
                start = end;
                x = end_x;
                y += height;
            }
            base += line.len() + 1;
        }
        output.publication_event("completed: styled text", 0);
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        crate::hooks::paint_reopen(window, |window| self.child.paint(window, cx));
    }
}
