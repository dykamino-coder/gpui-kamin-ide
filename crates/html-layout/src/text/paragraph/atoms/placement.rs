//! Раскладка атомов ДО замера абзаца (`lay_atoms`): струт и метрики прогонов,
//! точный размер и базовая линия каждого атома (с центральной базовой в
//! вертикальном тексте и низом коробки без базовой, §17.5.3), уровни руби над
//! и под строкой, свес аннотации руби (css-ruby-1 §4.4) и ширина распорки
//! атома в `letter_spans`. Здесь же трекинг последнего знака отрезка
//! (`tail_spacing`, css-text-3 §8.2), который в ширину строки не входит.

use crate::text::paragraph::*;
use crate::tolerance::COORD_EPS;
use gpui::{App, Pixels, Window, px, size};

impl Paragraph {
    /// Раскладка атомов ДО замера абзаца: перенос и высота строк зависят от
    /// их размеров, а внутри замера раскладывать нельзя (движок раскладки
    /// занят). Атом меряется по содержимому — в строку допускаются только
    /// атомы, чей размер от ширины строки не зависит (решает `layout::atom`).
    pub(crate) fn lay_atoms(&mut self, window: &mut Window, cx: &mut App) {
        self.invalidate_prepared();
        if let Some(run) = self.runs.first() {
            let id = window.text_system().resolve_font(&run.font);
            let size = run.font_size.unwrap_or(self.font_size);
            let ts = window.text_system();
            let (ascent, descent) = crate::text::fonts::metric_overrides::extents(
                &run.font,
                f32::from(size),
                (
                    f32::from(ts.ascent(id, size)),
                    f32::from(ts.descent(id, size)).abs(),
                ),
            );
            self.strut = (ascent, descent, f32::from(ts.x_height(id, size)));
        }
        self.refresh_run_metrics(window);
        self.atom_boxes.clear();
        let old_advances = self.letter_spans.len();
        let mut nested_layers = (0.0f32, 0.0f32);
        // Ruby atoms whose annotation may overhang neighbours: resolved after
        // the loop (the computation needs the whole paragraph).
        let mut overhangs: Vec<(usize, usize, usize, f32, f32, f32, RubyOverhangInfo)> = Vec::new();
        for slot in self.atoms.iter_mut() {
            let rounded = slot.el.layout_as_root(
                size(
                    gpui::AvailableSpace::MaxContent,
                    gpui::AvailableSpace::MaxContent,
                ),
                window,
                cx,
            );
            // Размер и базовая линия — ТОЧНЫЕ, без округления к точке
            // устройства (см. `LayoutTap`); щуп стоит прямо в обёртке, и его
            // смещение от неё и есть базовая линия.
            let s = slot
                .root
                .get()
                .map(|id| window.layout_exact(id).1)
                .unwrap_or(rounded);
            let (h, base, drop) =
                super::row_geometry::row_geometry(slot.root.get(), f32::from(s.height), window);
            // Базовая на самом ВЕРХУ коробки — признак того, что раскладка
            // базовой линии не нашла (таблица с пустой ячейкой отдаёт ноль).
            // По CSS 2.1 §17.5.3 и §10.8.1 тогда это низ коробки: «If there is
            // no such line box or table-row, the baseline is the bottom of
            // content edge of the cell box» (`min-height-applies-to-014`).
            let base = if base <= 0.0 && h > 0.0 { h } else { base };
            // Vertical mixed/upright lines use the central dominant baseline
            // (css-inline-3 §dominant-baseline auto; Blink
            // `ComputedStyle::GetFontBaseline`): the atom's central baseline —
            // its own content's central baseline, or the middle of its margin
            // box when it has none — sits on the line's central baseline,
            // which is (ascent − descent) / 2 above the strut's alphabetic
            // baseline used by the line model here.
            // CSS Ruby 1 §line-height aligns bases as ordinary inline text.
            // Our ruby units export an alphabetic baseline in this shaping
            // plane already; converting it again shifts the entire ruby by
            // the strut's alphabetic-to-central offset (Blink ruby_utils.cc,
            // ComputeEmHeight keeps text and annotations in one baseline set).
            let base = if self.rotated_central && slot.extents.is_empty() {
                let (asc, desc, _) = self.strut;
                let central = if (base - h).abs() < COORD_EPS {
                    h / 2.0
                } else {
                    base
                };
                central + (asc - desc) / 2.0
            } else {
                base
            };
            let w = f32::from(s.width);
            self.kept
                .note_size(self.atom_boxes.len(), w, f32::from(s.height));
            // Уровни одной стороны стоят стопкой в каждой колонке; выход за
            // коробку — по самой высокой стопке.
            let (mut over, mut under) = (0.0f32, 0.0f32);
            for (i, (below, inset, id)) in slot.extents.levels.iter().enumerate() {
                let Some(id) = id.get() else { continue };
                let extra = slot.extents.nested.get(i).map_or(0.0, |layers| {
                    layers
                        .iter()
                        .map(|(layer, before)| layer.extra(*below, *before, window))
                        .fold(0.0, f32::max)
                });
                let full = f32::from(window.layout_exact(id).1.height) + extra;
                let h = full - inset;
                if *below {
                    nested_layers.1 = nested_layers.1.max(full);
                    under = under.max(h);
                } else {
                    nested_layers.0 = nested_layers.0.max(full);
                    over = over.max(h);
                }
            }
            let len = self.text[slot.at..]
                .chars()
                .next()
                .map_or(0, char::len_utf8);
            if let Some(info) = &slot.extents.overhang {
                let ann_w = slot
                    .extents
                    .levels
                    .iter()
                    .filter_map(|(_, _, id)| id.get())
                    .map(|id| f32::from(window.layout_exact(id).1.width))
                    .fold(0.0f32, f32::max);
                let base_w = info.base_width.get().unwrap_or(w);
                overhangs.push((
                    self.atom_boxes.len(),
                    slot.at,
                    len,
                    w,
                    base_w,
                    ann_w,
                    info.clone(),
                ));
            }
            // What the atom's root reaches past its border box (CSS Overflow 3
            // §2.2), under the clipping and containment of its own boxes.
            let reach = slot.root.get().and_then(|id| {
                let r = window.layout_overflow_contribution(id);
                let inside = r.origin.x >= px(-COORD_EPS)
                    && r.origin.y >= px(-COORD_EPS)
                    && f32::from(r.right()) <= w + COORD_EPS
                    && f32::from(r.bottom()) <= f32::from(s.height) + COORD_EPS;
                (!inside).then_some(r)
            });
            self.atom_boxes.push(AtomBox {
                at: slot.at,
                h,
                base,
                drop,
                align: slot.align,
                over,
                under,
                shift: 0.0,
                reach,
            });
            // Пакет получит тот же приоритет, что последовательные вставки
            // в начало: последнее продвижение атома должно побеждать первым.
            self.letter_spans.push((slot.at..slot.at + len, px(w)));
        }
        super::advances::prepend_appended(&mut self.letter_spans, old_advances);
        // Свес аннотации руби над соседями (css-ruby-1 §4.4): распорка
        // уже на свес, атом сдвинут влево на начальный свес.
        if let Some(layers) = &self.ruby_layers {
            layers.set_nested(nested_layers);
        }
        self.invalidate_prepared();
        for (k, at, len, w, base_w, ann_w, info) in overhangs {
            let (start_oh, end_oh) = self.ruby_overhang(&info, at, len, w, base_w, ann_w, window);
            if start_oh + end_oh <= 0.0 {
                continue;
            }
            self.atom_boxes[k].shift = start_oh;
            if let Some(span) = self
                .letter_spans
                .iter_mut()
                .find(|(r, _)| *r == (at..at + len))
            {
                span.1 = px((w - start_oh - end_oh).max(0.0));
                self.invalidate_prepared();
            }
        }
        self.prepare_atom_fit(window, cx);
    }
}

impl Paragraph {
    /// Поставить атомы на места их строк: x — от продвижения до распорки
    /// плюс прижим строки (тот же, что у отрисовки), y — от базовой линии
    /// строки по `vertical-align`.
    /// Трекинг, который добавлен ПОСЛЕДНЕМУ знаку отрезка.
    ///
    /// По css-text-3 §8.2 межбуквенный интервал в конце строки не действует:
    /// он свисает за край и в ширину строки не входит. Пока входил, коробка
    /// шириной ровно в текст рвала последнее слово (`letter-spacing-200`).
    pub(crate) fn tail_spacing(&self, end: usize) -> Pixels {
        if end == 0 {
            return px(0.);
        }
        // Знак-распорка несёт ПОЛЕ строчной коробки, а не трекинг: вычитать
        // его на конце строки нельзя — иначе коробка теряет своё правое поле
        // и выходит уже на целый em (`word-space-transform-010`).
        if self.text[..end].ends_with('\u{feff}') {
            return px(0.);
        }
        // Принудительный разрыв единицей письма не является: трекинг конца
        // строки — у последнего знака ПЕРЕД ним (css-text-3 §8.2). Пока брался
        // трекинг самого `\n`, строка с `<span>` вокруг перевода строки
        // теряла или сохраняла лишний зазор (`letter-spacing-end-of-line-002`).
        let body = self.text[..end].trim_end_matches('\n');
        if body.is_empty() {
            return px(0.);
        }
        let (at, last) = body.char_indices().next_back().unwrap_or((0, ' '));
        // Before the `\n` may sit an inline box margin spacer or an atom
        // carrier: their "tracking" is the box advance, not letter-spacing,
        // and must not be removed (`text-indent-intrinsic-*`,
        // `word-space-transform-011`).
        if body.len() < end
            && (matches!(last, '\u{feff}' | '\u{fffc}' | '\u{200b}')
                || self.atom_boxes.iter().any(|b| b.at == at)
                || self.spacers.contains(&at))
        {
            return px(0.);
        }
        self.prepared()
            .letters
            .first(at)
            .map_or(self.letter_spacing, |i| self.letter_spans[i].1)
    }
}
