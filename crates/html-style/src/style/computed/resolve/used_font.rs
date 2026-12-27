//! Первичное лицо: computed размер отдельно от дескриптора и свойства подгонки.

use super::*;
use {
    kamin_font_facts::font_facts::FontMetricFacts, kamin_font_facts::font_facts::FontMetricQuery,
    kamin_font_facts::font_facts::UsedFont,
};

fn aspect(facts: &FontMetricFacts, metric: u8) -> Option<f32> {
    match metric {
        0 => facts.x_height,
        1 => facts.cap_height,
        2 => facts.zero_advance,
        3 => facts.ideographic_advance,
        4 => facts.ideographic_vertical_advance,
        _ => None,
    }
    .map(|m| m.px)
    .filter(|m| m.is_finite() && *m >= 0.0)
}

impl Computed {
    pub(super) fn font_aspect(&self, family: &str, metric: u8, vcx: ValueCx<'_>) -> Option<f32> {
        let mut request = self.font_request(family, 1.0);
        request.metric_query = FontMetricQuery::Adjustment;
        let facts = vcx
            .doc
            .font_provider()
            .metrics(request, &vcx.doc.font_snapshot())
            .ok()?;
        aspect(&facts, metric)
    }

    /// `from-font` публикуется числом; потомок наследует пропорцию предка.
    /// Без сырой метрики вычисляется none: https://drafts.csswg.org/css-fonts-5/#font-size-adjust-prop
    pub fn compute_font_adjust(&mut self, family: &str, vcx: ValueCx<'_>) {
        if let Some((shifted, _)) = self.inh.font.font_size_adjust
            && let Some(metric) = shifted
                .checked_sub(crate::style::computed::SIZE_ADJUST_FROM_FONT)
                .filter(|m| *m < 5)
        {
            let descriptor = self.font_descriptor_scale(family, vcx);
            self.inh.font.font_size_adjust = Some(
                self.font_aspect(family, metric, vcx)
                    .map_or((u8::MAX, 0.0), |ratio| (metric, ratio * descriptor)),
            );
        }
    }

    fn font_descriptor_scale(&self, family: &str, vcx: ValueCx<'_>) -> f32 {
        let snapshot = vcx.doc.font_snapshot();
        let slope = if self.inh.font.oblique == Some(true) {
            2
        } else {
            u8::from(self.inh.font.italic == Some(true))
        };
        snapshot
            .matching_face(family, self.font_request(family, 1.0))
            .map_or_else(|| snapshot.size_adjust(family, slope), |f| f.adjust)
    }

    /// `font-size-adjust`, если он подгоняет шрифт: метрика и желаемая доля.
    /// `none` (и `from-font` без метрики) хранится как `(u8::MAX, 0.0)`, чтобы
    /// перебить унаследованное значение, но ничего не подгоняет.
    pub fn font_adjustment(&self) -> Option<(u8, f32)> {
        self.inh
            .font
            .font_size_adjust
            .filter(|(metric, _)| *metric < 5)
    }

    /// Результат для first available face; не изменяет CSS-значения элемента.
    pub fn used_font(&self, fallback_px: f32, vcx: ValueCx<'_>) -> UsedFont {
        let family = match self.inh.font.font_family.as_deref() {
            Some(f) => f,
            None if self.inh.font.monospace == Some(true) => vcx
                .doc
                .font_snapshot()
                .mono_family(self.inh.text_flow.lang.as_deref()),
            None => "",
        };
        self.used_font_for(family, fallback_px, vcx)
    }

    /// Selection and adjustment depend only on the inputs of the request, so
    /// equal requests of one document share the result (`used_font_memo`).
    pub fn used_font_for(&self, family: &str, fallback_px: f32, vcx: ValueCx<'_>) -> UsedFont {
        let computed_px = match self.inh.font.font_size {
            Some(Len::Px(v)) => v,
            Some(Len::Em(k) | Len::Pct(k)) => k * fallback_px,
            _ => fallback_px,
        };
        let request = self.font_request(family, computed_px);
        let key = crate::values::UsedFontKey {
            font: &self.inh.font,
            language: request.language,
            orientation: request.orientation,
            family,
            computed_px,
        };
        vcx.doc
            .used_font_memo(key, || self.select_used_font(family, computed_px, vcx))
    }

    fn select_used_font(&self, family: &str, computed_px: f32, vcx: ValueCx<'_>) -> UsedFont {
        let snapshot = vcx.doc.font_snapshot();
        let selected = vcx
            .doc
            .font_provider()
            .select(self.font_request(family, computed_px), &snapshot)
            .ok();
        let descriptor = self.font_descriptor_scale(family, vcx);
        let adjustment = self.font_adjustment().and_then(|(metric, want)| {
            if !want.is_finite() {
                return None;
            }
            let have = self
                .font_aspect(family, metric, vcx)
                .or_else(|| match metric {
                    // https://github.com/w3c/csswg-drafts/issues/6384#issuecomment-2163284492
                    // Отсутствующая метрика использует fallback единицы
                    // (css-values-4 §6.1.1); from-font выше требует самой метрики.
                    0 | 2 => Some(0.5),
                    1 => {
                        let mut request = self.font_request(family, 1.0);
                        request.metric_query = FontMetricQuery::Adjustment;
                        vcx.doc
                            .font_provider()
                            .metrics(request, &snapshot)
                            .ok()?
                            .ascent
                            .map(|m| m.px)
                    }
                    3 | 4 => Some(1.0),
                    _ => None,
                });
            have.map(|have| (want, have * descriptor))
        });
        UsedFont::new(selected, computed_px, descriptor, adjustment)
    }

    /// Псевдоэлемент заменяет размер вместе с его независимой подгонкой.
    pub fn overlay_font_size(&mut self, pseudo: &Computed) {
        self.inh.font.font_size = match (self.inh.font.font_size, pseudo.inh.font.font_size) {
            (Some(Len::Px(parent)), Some(Len::Pct(scale))) => Some(Len::Px(parent * scale)),
            (parent, size) => size.or(parent),
        };
        self.inh.font.font_size_adjust = pseudo
            .inh
            .font
            .font_size_adjust
            .or(self.inh.font.font_size_adjust);
    }

    /// Числовая высота строки относится к computed размеру, не к контурам.
    pub fn numeric_line_px(&self, fallback_px: f32) -> Option<f32> {
        self.numeric_line_value_px(self.inh.font.line_height, fallback_px)
    }

    pub fn numeric_line_value_px(&self, line: Option<Len>, fallback_px: f32) -> Option<f32> {
        let computed = match self.inh.font.font_size {
            Some(Len::Px(v)) => v,
            Some(Len::Em(k) | Len::Pct(k)) => k * fallback_px,
            _ => fallback_px,
        };
        match line {
            Some(Len::Px(v)) => Some(v),
            Some(Len::Pct(k) | Len::Em(k)) => Some(k * computed),
            _ => None,
        }
    }
}

#[cfg(test)]
mod from_font_tests;
#[cfg(test)]
mod tests;

impl BoxStyle {
    /// In an inline the first-line style is the variant inherited through
    /// its ancestors. Only a block can originate a first formatted line.
    pub fn install_inline_first_line(&mut self, variant: BoxStyle) {
        self.reset_text_box.first_line = Some(Box::new(variant.into_computed()));
    }

    /// The first-line variant follows the same inline ancestry as the ordinary
    /// run. Preserve box geometry and the local vertical alignment.
    pub fn apply_first_line_font(&mut self, line: &Computed) {
        let variant = self.reset_text_box.first_line.take();
        let style = variant.as_deref().unwrap_or(line);
        self.inh.font = style.inh.font.clone();
        self.inh.text_ink = style.inh.text_ink.clone();
        let align = self.inh.text_flow.vertical_align;
        self.inh.text_flow = style.inh.text_flow.clone();
        if self.inh.text_flow.vertical_align != align {
            self.inh.text_flow.vertical_align = align;
        }
        self.overlay_pseudo_color(style.inh.ui.color);
    }
}
