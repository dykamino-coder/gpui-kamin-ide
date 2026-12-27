//! Струт корневой строчной коробки ПЕРВОЙ строки (`::first-line`, CSS Pseudo 4
//! §first-line-styling): свой шрифт, кегль и высота строки с метриками,
//! замеряемыми при раскладке; остальные строки берут струт абзаца.

use super::{Line, Paragraph};
use gpui::{Font, Pixels, Window};
use std::{cell::RefCell, rc::Rc};

/// A soft wrap can discard spaces, so the visible end alone cannot locate
/// the start of the next line. Keep the actual measured line and its resume.
#[derive(Clone, Debug, Default)]
pub struct FirstLineBreak {
    measured: Rc<RefCell<Option<(Line, usize)>>>,
    frozen: bool,
}

impl FirstLineBreak {
    pub(crate) fn freeze(&mut self) -> usize {
        self.frozen = true;
        self.measured
            .borrow()
            .as_ref()
            .map_or(usize::MAX, |(line, _)| line.range.end)
    }
}

#[derive(Clone, Debug)]
pub(super) struct Strut {
    font: Font,
    size: Pixels,
    height: f32,
    metrics: (f32, f32),
    boundary: Option<FirstLineBreak>,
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

    pub fn report_first_line(mut self, boundary: Option<FirstLineBreak>) -> Self {
        if let Some(strut) = &mut self.first_strut {
            strut.boundary = boundary;
        }
        self
    }

    fn boundary(&self) -> Option<&FirstLineBreak> {
        self.first_strut.as_ref()?.boundary.as_ref()
    }

    pub(super) fn publish_first_line(&self, lines: &[Line]) {
        if let Some(report) = self.boundary().filter(|b| !b.frozen) {
            let measured = lines
                .first()
                .zip(lines.get(1))
                .map(|(line, next)| (line.clone(), next.range.start));
            report.measured.replace(measured);
        }
    }

    pub(super) fn pinned_first(&self) -> Option<(Line, usize)> {
        let report = self.boundary().filter(|b| b.frozen)?;
        report.measured.borrow().clone()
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

#[test]
fn first_wrap_keeps_its_visible_end_and_skipped_space() {
    use super::{Align, Wrap};
    use gpui::{font, px};
    let mut boundary = FirstLineBreak::default();
    let paragraph = Paragraph::new(
        "A B".into(),
        vec![],
        px(10.),
        px(20.),
        Align::Left,
        Wrap::default(),
    )
    .first_line_box(font("monospace"), px(20.), 20.)
    .report_first_line(Some(boundary.clone()));
    assert_eq!(paragraph.lay(None, &[]).len(), 1);
    paragraph.publish_first_line(&[Line::test(0..1, px(20.)), Line::test(2..3, px(20.))]);
    assert_eq!(boundary.freeze(), 1);
    let final_pass = paragraph.report_first_line(Some(boundary));
    let lines = final_pass.lay(None, &[]);
    assert_eq!(
        lines
            .iter()
            .map(|line| line.range.clone())
            .collect::<Vec<_>>(),
        [0..1, 2..3]
    );
    assert_eq!(lines[0].width, px(20.));
}
