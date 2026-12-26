//! Отрисовка куска строки сплошным набором (`paint_line`): текст режется на
//! прогоны по уровням bidi (UAX #9, `plaintext` — по первому сильному знаку)
//! и ставится в ВИДИМОМ порядке, каждый прогон набирается своим набором;
//! общая базовая линия строки для прогонов разного кегля (CSS 2.1 §10.8.1),
//! стороны полос коробок по видимым соседям, подложка, оформление до и
//! после глифов (css-text-decor-3 §2.1), знаки акцента, и знак обрыва у
//! обрезанного края своим набором в шрифте блока.

use crate::text::paragraph::prepared::paint_runs::PaintRuns;
use crate::text::paragraph::*;
use gpui::{App, Pixels, Point, Window, point, px};

impl Paragraph {
    /// Набрать кусок строки и поставить его прогоны в ВИДИМОМ порядке.
    ///
    /// Двунаправленный текст набирается в логическом порядке, а на экран идёт
    /// в видимом. Переставлять ЗНАКИ нельзя — рвётся арабская вязь, поэтому
    /// строка режется на прогоны по уровням встроенности: порядок прогонов
    /// считаем сами, а каждый прогон набирает сам набор. Правому прогону
    /// сторона сообщается знаком управления: внутри него набор и переставит
    /// знаки, и развернёт парные скобки.
    pub(crate) fn paint_line(
        &self,
        range: &std::ops::Range<usize>,
        runs: &PaintRuns<'_>,
        at: Point<Pixels>,
        suffix: &str,
        window: &mut Window,
        cx: &mut App,
    ) -> (Option<Pixels>, bool) {
        self.decor_flat_line(range, at, suffix);
        self.decor_line_run(window, |window| {
            self.paint_line_contents(range, runs, at, suffix, window, cx)
        })
    }

    fn paint_line_contents(
        &self,
        range: &std::ops::Range<usize>,
        runs: &PaintRuns<'_>,
        at: Point<Pixels>,
        suffix: &str,
        window: &mut Window,
        cx: &mut App,
    ) -> (Option<Pixels>, bool) {
        // Пустой отрезок разбору двунаправленности отдавать нельзя: он берёт
        // уровень по первому знаку и падает на конце текста. Пустая строка
        // бывает у абзаца из одних пробелов и после жёсткого разрыва в конце.
        if range.start >= range.end || range.end > self.text.len() {
            return self.paint_empty_line(range, at, suffix, window, cx);
        }
        let Some((base, visual)) = self.resolved_visual(range, false) else {
            return (None, false);
        };
        let mut x = at.x;
        // Базовая линия набранного текста строки (от верха строки): знак
        // обрыва, набранный ОТДЕЛЬНО, садится на неё (css-overflow-4 §5:
        // маркер — строчный ребёнок блока на линии строки), а не на свою —
        // у строки-замены кегля блока внутри крупного `<span>` своя базовая
        // линия выше на разницу подъёмов (`text-overflow-string-*`).
        // CSS 2.1 §10.8.1: splitting a line into bidi runs must not give
        // smaller-font runs independent baselines. The complete line supplies
        // the ascent/descent used to align every shaped visual piece.
        // A woven-in mark (clamp ellipsis, hyphen) is in the block's font: it
        // sits on the line's baseline instead of moving the run's glyphs to
        // a baseline of its own (`text-wrap-balance-line-clamp-002`: a 4rem
        // ellipsis with `line-height: 1rem` dropped the clamped line out).
        let shared = visual.len() > 1 || !suffix.is_empty() || self.prepared().has_metric_overrides;
        let metrics = (shared && self.run_metrics.len() != self.runs.len())
            .then(|| self.measure_runs(window));
        let common_base = shared
            .then(|| self.base_with_metrics(range, metrics.as_deref().unwrap_or(&self.run_metrics)))
            .flatten()
            .map(px);
        let mut line_base: Option<Pixels> = common_base;
        let mut line_exact = false;
        let block_mark = self.is_block_mark(suffix);
        let marker_prefix = block_mark && base.is_rtl();
        if marker_prefix {
            x += self.suffix_width(suffix, range.start, window);
        }
        let neighbours = self
            .prepared()
            .has_bands
            .then(|| prepared::visual_order::VisualOrder::new(self, visual.iter().copied()));
        for (start, end, rtl) in visual {
            let run = start..end;
            // Знак обрыва — у обрезанного КРАЯ: обычно это логический
            // конец строки; при письме справа налево контейнер режет левый
            // край, то есть логическое НАЧАЛО — знак идёт префиксом
            // первого прогона.
            // Строка-замена (`text-overflow: "…"`) рисуется ОТДЕЛЬНЫМ
            // набором — как и при письме справа налево, и как это уже
            // делает `paint_justified`. Вплетение её в набор последнего
            // прогона (`shape` приклеивает суффикс к последнему куску)
            // отдавало ей шрифт И кегль обрезанного куска: эмодзи-маркер в
            // Ahem не рисовался вовсе (`text-overflow-string-003`), а
            // «你好 🟢» выходил кеглем 30px (`-013`). Блоковый маркер тоже
            // рисуется отдельно: его isolate не принимает уровень прогона.
            // Знак переноса остаётся частью слова (`hyphens-manual-011`).
            let own_mark = !suffix.is_empty() && self.overflow_marker.as_deref() == Some(suffix);
            let (tail, at_start) = if block_mark {
                ("", false)
            } else if self.wrap.rtl {
                (if run.start == range.start { suffix } else { "" }, true)
            } else if own_mark {
                ("", false)
            } else {
                (if run.end == range.end { suffix } else { "" }, false)
            };
            // Band sides at this piece's visual edges (see `cut_piece_sides`).
            let mut piece = runs.slice(&run);
            if let Some(neighbours) = &neighbours {
                let (left, right) = neighbours.neighbours(&run);
                self.cut_piece_sides(&mut piece, &run, rtl, left, right);
            }
            let Some(shaped) =
                self.shape_piece(&run, piece, rtl, if at_start { "" } else { tail }, window)
            else {
                continue;
            };
            let width = shaped.width;
            let base = (self.line_height - shaped.ascent - shaped.descent) / 2.0 + shaped.ascent;
            let target = common_base.unwrap_or_else(|| {
                use crate::text::metrics::{used_baseline, used_metric};
                px(used_baseline(
                    f32::from(self.line_height),
                    used_metric(f32::from(shaped.ascent), self.metric_scale),
                    used_metric(f32::from(shaped.descent), self.metric_scale),
                    self.metric_scale,
                ))
            });
            if common_base.is_none() {
                line_base = Some(line_base.map_or(target, |b: Pixels| b.max(target)));
            }
            line_exact |= shaped
                .runs
                .iter()
                .any(|r| window.text_system().pixel_exact_glyphs(r.font_id));
            if at_start && !tail.is_empty() {
                // Знак обрыва СЛЕВА от куска: рисуется на своём месте, а
                // кусок сдвигается на его ширину.
                let ell = self.suffix_width(tail, run.start, window);
                self.paint_suffix(
                    tail,
                    run.start,
                    point(x, at.y),
                    Some(target),
                    line_exact,
                    window,
                    cx,
                );
                x += ell;
            }
            let at = point(at.x, at.y + target - base);
            // Подложка прогона (`background` на `<span>`) рисуется ОТДЕЛЬНЫМ
            // вызовом: `paint` кладёт только глифы. Пока его не звали, фон
            // строчного элемента не появлялся вовсе — проверено пробой, где
            // `background: green; color: transparent` давал пустую страницу.
            self.paint_run_background(&shaped, point(x, at.y), window, cx);
            // css-text-decor-3 §2.1 «underlines and overlines … are drawn
            // below the text, line-throughs above it» (painting order).
            let (piece_at, run_ref, shaped_ref) = (point(x, at.y), &run, &shaped);
            let lines = |through: bool| {
                move |p: &Self, window: &mut Window| {
                    let (run, shaped) = (run_ref, shaped_ref);
                    p.paint_decor_shaped(run, shaped, piece_at, px(0.), rtl, range, through, window)
                }
            };
            self.decor_place(window, lines(false));
            let origin = self.text_raster_origin(&shaped, point(x, at.y), window);
            let _ = shaped.paint(
                origin,
                self.line_height,
                gpui::TextAlign::Left,
                None,
                window,
                cx,
            );
            self.decor_place(window, lines(true));
            if !self.emph_spans.is_empty() {
                self.paint_emphasis(&run, &shaped, point(x, at.y), rtl, window, cx);
            }
            x += width;
        }
        if self.decor_on() {
            self.flush_decor(window);
        }
        // Строка-замена — за текстом строки, своим шрифтом и кеглем.
        if block_mark
            || (!self.wrap.rtl
                && !suffix.is_empty()
                && self.overflow_marker.as_deref() == Some(suffix))
        {
            let anchor = if block_mark {
                range.start
            } else {
                range.end.saturating_sub(1).max(range.start)
            };
            self.paint_suffix(
                suffix,
                anchor,
                point(if marker_prefix { at.x } else { x }, at.y),
                line_base,
                line_exact,
                window,
                cx,
            );
        }
        (line_base, line_exact)
    }
}
