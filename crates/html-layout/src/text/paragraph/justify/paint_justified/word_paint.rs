//! Отрисовка слов строки (`paint_words`): прогоны, набор, место по раздаче или зеркалу,
//! сдвиги `vertical-align`/`position: relative`, подложка, оформление, знаки акцента;
//! вертикальная поправка отдельно набранного куска (CSS 2.1 §10.8.1).

use super::{Edge, JustifiedPaint};
use crate::text::paragraph::*;
use gpui::{App, Pixels, SharedString, Window, point, px};

impl Paragraph {
    pub(crate) fn paint_words(
        &self,
        context: JustifiedPaint<'_>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let JustifiedPaint {
            range,
            segs,
            words,
            ltr_place,
            logical_run,
            place_index,
            step,
            from,
            mirror,
            bounds,
            dx,
            y,
            pad,
            logical_at,
            placed,
        } = context;
        let line_base = self.shared_base(range);
        // The visual neighbour index serves only words placed by visual
        // pieces: a line without reordered pieces never builds it.
        let order_index = std::cell::OnceCell::new();
        let order = || {
            order_index.get_or_init(|| {
                prepared::visual_order::VisualOrder::new(
                    self,
                    ltr_place.iter().map(|p| (p.0, p.1, p.2)),
                )
            })
        };
        // One run buffer for the line, refilled per word.
        let mut runs = Vec::new();
        let mut fixed = vec![None; words.len()];
        for &(i, x) in logical_run {
            fixed[i].get_or_insert(x);
        }
        let mut decor_prev: Option<(usize, Pixels, Pixels, Pixels)> = None;
        // Only the decorations of one place are painted again (`decor::host`).
        let only = self.decor_only();
        let mut boxes: Vec<(Pixels, Pixels, Pixels)> = Vec::with_capacity(words.len());
        for (wi, word) in words.iter().enumerate() {
            // Один блок под текст слова: `Arc<str>` прямо из среза, без
            // промежуточной `String`, которую тут же пришлось бы копировать.
            let slice: SharedString =
                std::sync::Arc::<str>::from(&self.text[word.range.clone()]).into();
            // Полоса строчной коробки продолжается сквозь слова (см.
            // `slice_runs_banded`); при rtl слова зеркалятся, и стороны
            // меняются местами — там прежний счёт.
            match place_index.at(word.range.start) {
                Some(k) => self.visual_band_runs(ltr_place, order(), k, &word.range, &mut runs),
                None if self.wrap.rtl => self.mirrored_band_runs(&word.range, &mut runs),
                None => runs = self.own_banded_runs(&word.range),
            }
            let decor = self.decor_on();
            if decor {
                for r in runs.iter_mut() {
                    r.underline = None;
                    r.strikethrough = None;
                }
            }
            let spacing = self
                .prepared()
                .letters
                .first(word.range.start)
                .map_or(self.letter_spacing, |i| self.letter_spans[i].1);
            let visual = placed(word.range.start, word.range.end);
            let overridden = runs
                .iter()
                .any(|r| crate::text::fonts::metric_overrides::has_overrides(&r.font));
            let shaped = if visual.map_or(self.wrap.rtl, |v| v.1) {
                // A right-to-left level piece: glyphs in visual order (UAX #9
                // L2/L4), shaped once under an RLO like `shape`.
                let body = controlled_shape::text(&slice, &mut runs, true);
                window
                    .text_system()
                    .with_ligature_breaking(false)
                    .shape_line_rtl(body, self.font_size, &runs, spacing)
            } else {
                window
                    .text_system()
                    .with_ligature_breaking(false)
                    .shape_line_spaced(slice, self.font_size, &runs, None, spacing)
            };
            let logical = (self.x_at(segs, word.range.start, Edge::Start) - from)
                + step * word.spaces_before as f32;
            // При письме справа налево строка раздаётся от ПРАВОГО края:
            // первое слово встаёт справа, последнее — слева. Раздача слева
            // направо переворачивала порядок слов на выключенной строке.
            let x = match fixed[wi] {
                Some(x) => x,
                // A right-to-left line starts at its mirror axis: its
                // logical extent ends at the visual left.
                None if visual.is_some() => {
                    let left = if self.wrap.rtl {
                        mirror - logical_at(range.end)
                    } else {
                        bounds.origin.x + dx
                    };
                    left + visual.map_or(px(0.), |v| v.0)
                }
                None if self.wrap.rtl => mirror - logical - shaped.width,
                None => bounds.origin.x + dx + logical,
            };
            // Сдвиг куска по вертикали: надстрочный и подстрочный знак стоят
            // выше и ниже базовой линии, оставаясь в той же строке.
            let dy = self
                .prepared()
                .shifts
                .first(word.range.start)
                .map_or(px(0.), |i| self.shift_spans[i].1);
            // Относительный сдвиг двигает ТОЛЬКО отрисовку куска: место в
            // потоке за ним сохраняется, соседи не съезжают (§9.4.3).
            let ((rx, ry), (bx, by)) = self
                .prepared()
                .relatives
                .first(word.range.start)
                .map(|i| {
                    let (_, v, b) = self.rel_spans[i];
                    (v, b)
                })
                .unwrap_or(((0.0, 0.0), (0.0, 0.0)));
            // Слово набирается своим вызовом, и `ShapedLine::paint` ставит
            // его базовую линию по СВОИМ подъёму и спуску. Сплошной набор
            // строки берёт наибольшие по всей строке — куски разного кегля
            // стоят на одной базовой линии (§10.8): слово опускается на разницу.
            let word_base = if overridden {
                Some(f32::from(
                    (self.line_height - shaped.ascent - shaped.descent) / 2.0 + shaped.ascent,
                ))
            } else {
                self.base_of(&word.range)
            };
            let fix = self.piece_fix_with(&word.range, word_base, line_base, pad);
            let at = point(x + px(rx), y + dy + px(ry) + fix);
            // Подложка прогона — отдельным вызовом, см. выше. Она — коробка
            // своего строчного элемента и едет его сдвигом, а не сдвигом
            // относительного потомка (`position-relative-033`).
            let box_at = point(at.x - px(rx - bx), at.y - px(ry - by));
            if !only {
                self.paint_run_background(&shaped, box_at, window, cx);
            }
            // The decorations of the gap before the word, from the right
            // edge of the last word to the left edge of this one (a
            // stretched space is decorated too, css-text-decor-3 §2.1).
            if let Some((end, right, base, pdy)) = decor_prev
                && end < word.range.start
                && !self.wrap.rtl
            {
                let left = at.x;
                let gap = end..word.range.start;
                for through in [false, true] {
                    self.decor_place(window, |p, window| {
                        let x_of = |_: usize, _: usize| (right, left);
                        p.paint_decor(gap.clone(), &x_of, base, pdy, range, through, window);
                    });
                }
            }
            let word_lines = |through: bool| {
                let (word_range, shaped) = (&word.range, &shaped);
                move |p: &Self, window: &mut Window| {
                    p.paint_decor_shaped(word_range, shaped, at, dy, false, range, through, window)
                }
            };
            self.decor_place(window, word_lines(false));
            if !only {
                let origin = self.text_raster_origin(&shaped, at, window);
                let _ = shaped.paint(
                    origin,
                    self.line_height,
                    gpui::TextAlign::Left,
                    None,
                    window,
                    cx,
                );
            }
            self.decor_place(window, word_lines(true));
            let base =
                at.y + (self.line_height - shaped.ascent - shaped.descent) / 2.0 + shaped.ascent;
            decor_prev = Some((word.range.end, at.x + shaped.width, base, dy));
            if !self.emph_spans.is_empty() && !only {
                self.paint_emphasis(
                    &word.range,
                    &shaped,
                    at,
                    visual.is_some_and(|v| v.1),
                    window,
                    cx,
                );
            }
            boxes.push((x, shaped.width, dy));
            if !only {
                self.paint_word_gap(
                    context,
                    word,
                    wi,
                    x,
                    dy,
                    shaped.width,
                    line_base,
                    window,
                    cx,
                );
            }
        }
        if self.wrap.rtl && step > px(0.) && !only {
            self.paint_rtl_gaps(context, &boxes, window);
        }
        if self.decor_on() {
            self.flush_decor(window);
        }
    }
}
