//! Адрес строки по содержимому сохраняется при смене ширины фрагментаинера.
use super::FlowMeasure;
use crate::layout::fragment::token::fc::InlineState;
use crate::layout::fragment::types::StackAxis;
use gpui::{Pixels, Point, Size, Window};
use std::rc::Rc;

#[derive(Clone, Debug, Default)]
#[test_pub]
pub(crate) struct ContentLine {
    #[test_pub]
    pub(crate) paragraph: usize,
    #[test_pub]
    pub(crate) byte: usize,
    #[test_pub]
    pub(crate) state: InlineState,
    #[test_pub]
    pub(crate) top: f32,
    #[test_pub]
    pub(crate) bottom: f32,
    /// Проекция уже потреблённого префикса относительно начала самого IFC.
    /// Не переносится вместе с координатами владельца и не содержит clearance строки.
    #[test_pub]
    pub(crate) prefix: f32,
    /// Остаток предыдущего фрагментаинера перед этой строкой (css-break-3 §5.3).
    #[test_pub]
    pub(crate) consumed_before: f32,
}

impl FlowMeasure {
    pub(super) fn paragraph_resume(&self, ordinal: usize) -> Rc<super::inline::Cursor> {
        let mut resumes = self.resumes.borrow_mut();
        let len = resumes.len().max(ordinal + 1);
        resumes.resize_with(len, Rc::default);
        resumes[ordinal].clone()
    }

    pub(crate) fn resume_lines(&self, lines: &[ContentLine], from: f32) {
        for cell in self.resumes.borrow().iter() {
            cell.reset();
        }
        let mut first = std::collections::HashMap::<usize, &ContentLine>::new();
        for line in lines
            .iter()
            .filter(|l| l.bottom > from + crate::tolerance::COORD_EPS)
        {
            first
                .entry(line.paragraph)
                .and_modify(|first| {
                    if line.byte < first.byte {
                        *first = line;
                    }
                })
                .or_insert(line);
        }
        for (paragraph, line) in first {
            self.paragraph_resume(paragraph)
                .resume_at(line.state.clone(), line.prefix);
        }
    }

    /// Адреса содержимого используют ту же проекцию, что cuts и распорки.
    pub(crate) fn content_lines_axis(
        &self,
        origin: Point<Pixels>,
        size: Size<Pixels>,
        axis: StackAxis,
        window: &mut Window,
    ) -> Vec<ContentLine> {
        let mut out = Vec::new();
        self.records.for_each(window, |bounds, record| {
            let Some(offset) = record.offset(origin, size, axis, bounds) else {
                return;
            };
            out.extend(record.content.borrow().iter().cloned().map(|mut l| {
                l.top += offset;
                l.bottom += offset;
                l
            }));
        });
        out
    }
}
