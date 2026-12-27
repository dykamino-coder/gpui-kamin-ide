//! Струт корневой строчной коробки ПЕРВОЙ строки (`::first-line`, CSS Pseudo 4
//! §first-line-styling): свой шрифт, кегль и высота строки с метриками,
//! замеряемыми при раскладке; остальные строки берут струт абзаца.

use super::Paragraph;
use gpui::{Font, Pixels, Window};

#[derive(Clone, Debug)]
pub(super) struct Strut {
    font: Font,
    size: Pixels,
    height: f32,
    metrics: (f32, f32),
    boundary: Option<std::rc::Rc<std::cell::Cell<usize>>>,
}

impl Paragraph {
    pub fn first_line_box(mut self, font: Font, size: Pixels, height: f32) -> Self {
        self.first_strut = Some(Box::new(Strut {
            font,
            size,
            height,
            metrics: (0.0, 0.0),
            boundary: None,
        }));
        self
    }

    pub fn report_first_line(
        mut self,
        boundary: Option<std::rc::Rc<std::cell::Cell<usize>>>,
    ) -> Self {
        if let Some(strut) = &mut self.first_strut {
            strut.boundary = boundary;
        }
        self
    }

    pub(super) fn publish_first_line(&self, end: usize) {
        if let Some(boundary) = self.first_strut.as_ref().and_then(|s| s.boundary.as_ref()) {
            boundary.set(if end < self.text.len() {
                end
            } else {
                usize::MAX
            });
        }
    }

    pub(super) fn measure_first_strut(&mut self, window: &mut Window) {
        let Some(strut) = &mut self.first_strut else {
            return;
        };
        let ts = window.text_system();
        let id = ts.resolve_font(&strut.font);
        strut.metrics = crate::text::fonts::metric_overrides::extents(
            &strut.font,
            f32::from(strut.size),
            (
                f32::from(ts.ascent(id, strut.size)),
                f32::from(ts.descent(id, strut.size)).abs(),
            ),
        );
    }

    pub(super) fn root_line_box(&self, start: usize) -> (f32, (f32, f32)) {
        if start == 0
            && let Some(strut) = &self.first_strut
        {
            return (strut.height, strut.metrics);
        }
        (f32::from(self.line_height), self.strut_box)
    }
}
