//! Measurement and prepaint materialize the same current line fragment.
use super::super::{Line, Paragraph};

impl Paragraph {
    pub(crate) fn current_fragment_lines(&mut self, lines: Vec<Line>) -> Vec<Line> {
        let Some(cursor) = self
            .fragment
            .as_ref()
            .map(|flow| flow.node.resume.clone())
            .filter(|cursor| cursor.is_fragment())
        else {
            return lines;
        };
        self.lines = lines;
        let pads = self.line_padding();
        self.publish_fragment_lines(&pads, f32::from(self.line_height));
        let inline = self
            .fragment
            .as_ref()
            .expect("fragment cursor")
            .node
            .geometry
            .borrow()
            .inline
            .first()
            .cloned()
            .unwrap_or_default();
        if let Some(count) = cursor.select(&inline) {
            self.lines.truncate(count);
        }
        std::mem::take(&mut self.lines)
    }
}

#[cfg(test)]
mod tests {
    //! Current line payloads retain source byte addresses across changing widths.
    use crate::layout::fragment::flow::{FlowMeasure, inline::Cursor};
    use crate::layout::fragment::token::{Space, Token};
    use crate::layout::fragment::types::StackAxis;
    use crate::text::paragraph::{Align, Paragraph, Seg, Wrap};
    use gpui::px;
    use std::{rc::Rc, sync::Arc};

    fn paragraph(
        input: Option<Token>,
        height: f32,
        offset: f32,
        keep: (usize, usize),
    ) -> (Paragraph, Rc<Cursor>) {
        let cursor = Rc::new(
            Cursor::for_fragment(
                Space {
                    block_size: Some(height),
                    ..Space::pages()
                },
                offset,
                input,
            )
            .unwrap(),
        );
        let paragraph = Paragraph::new(
            "a a a a a a a a".into(),
            vec![],
            px(10.),
            px(20.),
            Align::Left,
            Wrap::default(),
        )
        .fragment_flow(
            Some(Rc::new(FlowMeasure::for_fragment(cursor.clone()))),
            StackAxis::Horizontal,
            keep,
        );
        (paragraph, cursor)
    }

    fn lines(paragraph: &mut Paragraph, width: f32) -> Vec<std::ops::Range<usize>> {
        let segs: Vec<_> = (0..paragraph.text.len())
            .map(|i| Seg {
                positions: Default::default(),
                start: i,
                end: i + 1,
                offset: px(i as f32 * 10.),
                layout: Arc::new(gpui::LineLayout {
                    width: px(10.),
                    ..Default::default()
                }),
            })
            .collect();
        let split = paragraph.lay(Some(px(width)), &segs);
        let selected = paragraph.current_fragment_lines(split);
        let ranges = selected.iter().map(|line| line.range.clone()).collect();
        paragraph.lines = selected;
        ranges
    }

    #[test]
    fn each_fragment_keeps_only_its_lines_and_resumes_at_the_source_byte() {
        let mut input = None;
        let mut ranges = Vec::new();
        for width in [80., 40., 100.] {
            let (mut paragraph, cursor) = paragraph(input, 20., 0., (1, 1));
            let first = lines(&mut paragraph, width);
            assert_eq!(
                lines(&mut paragraph, width),
                first,
                "prepaint must use the measured payload"
            );
            ranges.extend(first);
            let selected = cursor.selected().unwrap();
            assert_eq!((selected.lines, selected.block_size), (1, 20.));
            input = selected.next;
        }
        assert!(input.is_none());
        assert_eq!(ranges, [0..7, 8..11, 12..15]);
    }

    #[test]
    fn deferred_ifc_has_no_paint_lines_and_preserves_the_first_line_address() {
        let (mut first, cursor) = paragraph(None, 60., 45., (2, 2));
        assert!(lines(&mut first, 40.).is_empty());
        let selected = cursor.selected().unwrap();
        assert_eq!(selected.block_size, 0.);
        let token = selected.next.unwrap();
        assert_eq!((token.seq, token.consumed), (0, 0.));
        assert!(token.flags.break_before);
        let (mut next, cursor) = paragraph(Some(token), 60., 0., (2, 2));
        assert_eq!(lines(&mut next, 40.), [0..3, 4..7]);
        let selected = cursor.selected().unwrap();
        assert_eq!(selected.lines, 2);
        assert_eq!(selected.next.unwrap().consumed, 40.);
    }

    #[test]
    fn an_indivisible_line_overflows_an_empty_fragment() {
        let (mut paragraph, cursor) = paragraph(None, 5., 0., (2, 2));
        assert_eq!(lines(&mut paragraph, 100.), [0..9]);
        let selected = cursor.selected().unwrap();
        assert_eq!(selected.block_size, 20.);
        assert_eq!(selected.next.unwrap().consumed, 20.);
    }
}
