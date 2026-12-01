//! Строители `Paragraph` для настройки из разметки: куски со своими
//! сдвигами, высотой строки, строчными коробками, украшениями, акцентом,
//! краями, трекингом, интервалом и правилами переноса; `plaintext`,
//! обратный порядок строк, `text-align-last`, трекинг и интервал абзаца,
//! ортогональный предел, вертикальное письмо, выделение, свисающая
//! пунктуация, распорки и края строчных коробок, вырезы обтекания.

use super::Paragraph;
use super::{Align, Wrap};
use crate::text::paragraph::probes::*;
use gpui::{ElementId, Hsla, Pixels};

impl Paragraph {
    /// Сдвиг кусков по вертикали: отрезок байт → смещение базовой линии.
    // Relative spans retain text ranges and both two-axis displacements.
    #[allow(clippy::type_complexity)]
    pub fn rel_spans(
        mut self,
        spans: Vec<(std::ops::Range<usize>, (f32, f32), (f32, f32))>,
    ) -> Self {
        self.invalidate_prepared();
        self.rel_spans = spans;
        self
    }
}

impl Paragraph {
    pub fn lh_spans(mut self, spans: Vec<(std::ops::Range<usize>, Pixels)>) -> Self {
        self.invalidate_prepared();
        self.lh_spans = spans;
        self
    }
}

impl Paragraph {
    /// Строчные коробки кусков и шрифт струта (см. поле `box_spans`).
    pub fn line_boxes(
        mut self,
        spans: Vec<(std::ops::Range<usize>, f32)>,
        strut: Option<(gpui::Font, Pixels)>,
    ) -> Self {
        self.invalidate_prepared();
        self.box_spans = spans;
        self.strut_run = strut;
        self
    }
}

impl Paragraph {
    /// The decorated runs of `pieces` (`inline::decor_spans`), the pieces of
    /// the paragraph of element `owner`; the pieces are kept when an inline
    /// element's decoration may change alone (`decor::host`).
    pub fn decorations(
        mut self,
        pieces: Vec<crate::text::inline::DecorPiece>,
        base: &gpui::TextStyle,
        owner: u64,
        vcx: crate::values::ValueCx<'_>,
    ) -> Self {
        self.invalidate_prepared();
        self.decor_spans = crate::text::inline::decor_spans(&pieces, base, vcx);
        let owner = u32::try_from(owner).unwrap_or(0);
        let inline = pieces.iter().any(|p| p.style.is_some());
        self.decor_source = (owner != 0 && inline)
            .then(|| Box::new(super::decor::DecorSource::new(pieces, base.clone(), owner)));
        self
    }
}

impl Paragraph {
    /// Куски со знаком акцента (см. поле `emph_spans`).
    pub fn emph_spans(mut self, spans: Vec<EmphSpan>) -> Self {
        self.invalidate_prepared();
        self.emph_spans = spans;
        self
    }
}

impl Paragraph {
    /// `text-box-trim` блока (см. поле `ruby_trim`).
    pub fn ruby_trim(mut self, t: crate::text::line_trim::Trim) -> Self {
        self.invalidate_prepared();
        self.ruby_trim = t;
        self
    }
}

impl Paragraph {
    /// Куски, прижатые к краю строки (см. поле `edge_spans`).
    pub fn edge_spans(mut self, spans: Vec<(std::ops::Range<usize>, bool, f32)>) -> Self {
        self.invalidate_prepared();
        self.edge_spans = spans;
        self
    }
}

impl Paragraph {
    pub fn shift_spans(mut self, spans: Vec<(std::ops::Range<usize>, Pixels)>) -> Self {
        self.invalidate_prepared();
        self.shift_spans = spans;
        self
    }
}

impl Paragraph {
    /// Трекинг по кускам: отрезок байт → своё значение.
    pub fn letter_spans(mut self, spans: Vec<(std::ops::Range<usize>, Pixels)>) -> Self {
        self.invalidate_prepared();
        self.letter_spans = spans;
        self
    }
}

impl Paragraph {
    /// Межсловный интервал по кускам: отрезок байт → своя добавка.
    pub fn word_spans(mut self, spans: Vec<(std::ops::Range<usize>, Pixels)>) -> Self {
        self.invalidate_prepared();
        self.word_spans = spans;
        self
    }
}

impl Paragraph {
    /// Правила переноса по кускам: отрезок байт → своё правило.
    pub fn spans(mut self, spans: Vec<(std::ops::Range<usize>, Wrap)>) -> Self {
        self.invalidate_prepared();
        self.spans = spans.into();
        self
    }
}

impl Paragraph {
    /// Выключка последней строки — своя, если разметка её задала.
    /// `unicode-bidi: plaintext`: логическая выключка, которую надо решать по
    /// стороне КАЖДОЙ строки.
    pub fn plaintext(mut self, align: Option<crate::style::computed::TextAlign>) -> Self {
        self.invalidate_prepared();
        self.plaintext = align;
        self
    }
}

impl Paragraph {
    /// Рисовать строки снизу вверх (см. поле `lines_reversed`).
    pub fn reversed_lines(mut self, on: bool) -> Self {
        self.invalidate_prepared();
        self.lines_reversed = on;
        self
    }
}

impl Paragraph {
    pub fn align_last(mut self, align: Option<Align>) -> Self {
        self.invalidate_prepared();
        self.align_last = align;
        self
    }
}

impl Paragraph {
    /// Трекинг: добавка к каждому знаку (`letter-spacing`).
    pub fn letter_spacing(mut self, extra: Pixels) -> Self {
        self.invalidate_prepared();
        self.letter_spacing = extra;
        self
    }
}

impl Paragraph {
    pub fn word_spacing(mut self, extra: Pixels) -> Self {
        self.invalidate_prepared();
        self.word_spacing = extra;
        self
    }
}

impl Paragraph {
    /// Предел ортогонального потока (см. поле `ortho_limit`).
    pub fn ortho_limit(mut self, limit: Option<Pixels>) -> Self {
        self.invalidate_prepared();
        self.ortho_limit = limit;
        self
    }
}

impl Paragraph {
    /// Вертикальное письмо и сторона набегания строк.
    pub fn vertical(mut self, on: bool, rl: bool) -> Self {
        self.invalidate_prepared();
        self.vertical = on;
        self.vertical_rl = rl;
        self
    }
}

impl Paragraph {
    /// Разрешить выделение мышью: абзац заводит своё состояние и область
    /// попадания.
    pub fn selectable(mut self, id: ElementId, highlight: Hsla) -> Self {
        self.invalidate_prepared();
        self.id = Some(id);
        self.highlight = highlight;
        self
    }
}

impl Paragraph {
    /// Свисающая пунктуация (`hanging-punctuation`).
    pub fn hanging(mut self, hanging: Option<crate::style::computed::Hanging>) -> Self {
        self.invalidate_prepared();
        self.hanging = hanging.unwrap_or_default();
        self
    }
}

impl Paragraph {
    /// Места знаков-распорок строчных коробок.
    pub fn spacers(mut self, spacers: Vec<usize>) -> Self {
        self.invalidate_prepared();
        self.spacers = spacers;
        self
    }

    /// Edge spacers with their inline boxes.
    pub fn spacer_edges(mut self, edges: Vec<(usize, u32, bool, bool)>) -> Self {
        self.invalidate_prepared();
        self.spacer_edges = edges;
        self
    }

    /// Where the paint writes the line fragments of the inline boxes.
    pub fn fragments_to(mut self, target: Option<crate::layout::retained::FragmentTarget>) -> Self {
        self.fragments = target.map(std::rc::Rc::new);
        self
    }

    /// Content extents of inline boxes with edge spacers.
    pub fn box_extents(mut self, extents: Vec<(u32, usize, usize)>) -> Self {
        self.invalidate_prepared();
        self.box_extents = extents;
        self
    }

    /// Вырезы обтекания (`shape-outside`).
    pub fn flow_shapes(
        mut self,
        flow: std::sync::Arc<(
            Vec<crate::layout::float::shapes::FloatShape>,
            Vec<crate::layout::float::shapes::FloatShape>,
        )>,
    ) -> Self {
        self.invalidate_prepared();
        self.flow = flow;
        self
    }
}
