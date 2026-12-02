//! Вспомогательные шаги отрисовки абзаца: прогоны с учётом выделения (без
//! подчёркиваний GPUI, когда оформление рисует сам абзац), выключенная
//! строка со знаком обрыва на её базовой линии, и смещение первой строки
//! при обратном порядке строк (`vertical-lr`) одним сложением от верха
//! коробки, как у `point_of`.

use crate::text::paragraph::prepared::paint_runs::PaintRuns;
use crate::text::paragraph::*;
use gpui::{Pixels, point, px};

impl Paragraph {
    pub(crate) fn selection_runs(
        &self,
        id: Option<&gpui::GlobalElementId>,
        window: &mut gpui::Window,
    ) -> PaintRuns<'_> {
        let selection = id
            .map(|global| {
                // Пустое выделение не меняет прогонов (см. `track_selection`).
                window.offscreen_inert(|window| {
                    let range = window.with_element_state::<Selection, _>(global, |state, _| {
                        let st = state.unwrap_or_default();
                        (st.range(), st)
                    });
                    (range, range.0 >= range.1)
                })
            })
            .unwrap_or((0, 0));
        let decor = self.decor_on();
        if selection.0 >= selection.1 && !decor {
            // Nothing to cut or strip: paint straight from the paragraph's runs.
            return PaintRuns::borrowed(&self.runs, &self.prepared().run_ends);
        }
        let mut runs = self.runs_with_selection(selection.0, selection.1);
        if decor {
            for r in runs.iter_mut() {
                r.underline = None;
                r.strikethrough = None;
            }
        }
        let mut runs = PaintRuns::new(runs);
        runs.selected = selection.0 < selection.1;
        runs
    }
}

impl Paragraph {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn paint_justified_line(
        &self,
        line: &Line,
        range: &std::ops::Range<usize>,
        segs: &[Seg],
        free: gpui::Pixels,
        bounds: gpui::Bounds<gpui::Pixels>,
        y: gpui::Pixels,
        pad: (f32, f32),
        dx: gpui::Pixels,
        window: &mut gpui::Window,
        cx: &mut gpui::App,
    ) {
        // Justified words and gap fills cut the line's bands into pieces of
        // their own: their boxes keep values only (`gpui::Window::paint_split_bands`).
        window.paint_split_bands(|window| {
            self.paint_justified(
                range, segs, free, line.width, bounds, y, pad, dx, window, cx,
            )
        });
        if line.ellipsis {
            let text = self.span(segs, line.range.start, range.end);
            let (_, _, step, absorbed, _) = self.prepare_words(range, segs, free);
            let expanded =
                step * self.justify_opps(range, range.end).saturating_sub(absorbed) as f32;
            self.paint_suffix(
                self.line_mark(line),
                line.range.start,
                point(bounds.origin.x + dx + text + expanded, y),
                // На базовую линию строки — ту же, на которую
                // `paint_justified` опускает слова (`block-ellipsis-005`:
                // знак кегля блока за `<span>` 1.5em стоял выше).
                self.shared_base(range).map(px),
                false,
                window,
                cx,
            );
        }
    }
}

impl Paragraph {
    pub(crate) fn reversed_offset(&self, count: usize, step: &dyn Fn(usize) -> Pixels) -> f32 {
        // Строки снизу вверх: место строки считается ОТ ВЕРХА коробки одним
        // сложением (`origin + px(смещение)`), как у `point_of`. Прежде
        // `origin + total - line_height` в f32 расходился с `point_of` в
        // последнем знаке, а глиф (`paint_glyph`: `floor` физической точки)
        // на ровной точке от этого падает на целую точку: текст стоял на
        // точку от щупа статической позиции — столбец красного в
        // `static-position/vlr-*` (замер по снимку: глиф x=49, коробка 48;
        // после правки оба 48).
        let rev_off: f32 = if self.lines_reversed && count > 0 {
            let total: f32 = (0..count).map(|i| f32::from(step(i))).sum();
            // The first reversed line owns its entire advance, including
            // annotation outsets. Its above inset is applied when painted.
            total - f32::from(step(0))
        } else {
            0.0
        };
        rev_off
    }
}
