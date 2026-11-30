//! Общие типы своей строчной раскладки: правила переноса `Wrap`, собранные из
//! CSS (`white-space`, `word-break`, `line-break`, `overflow-wrap`,
//! `direction`, `text-wrap`), выключка `Align`, готовая строка `Line`
//! (байтовый отрезок, ширина, обрыв, перенос, отступ), отступ первой
//! строки `Indent` (`text-indent` двумя частями: точки и доля ширины),
//! мягкий перенос и знак обрыва.

use gpui::Pixels;

/// Правила переноса, собранные из CSS.
#[derive(Clone, Copy, Debug, Default, PartialEq, Hash)]
pub struct Wrap {
    /// `white-space: nowrap`/`pre` — мягких переносов нет вовсе.
    pub nowrap: bool,
    /// `white-space: break-spaces` — пробел занимает место и даёт разрыв.
    pub(crate) break_spaces: bool,
    /// `word-break: break-all` — разрыв между любыми знаками слова.
    pub(crate) break_all: bool,
    /// `line-break: anywhere` — разрыв где угодно, поверх запретов.
    pub(crate) anywhere: bool,
    /// `word-break: keep-all` — иероглифы не рвутся, только по пробелам.
    pub(crate) keep_all: bool,
    /// Phrase detection falls back to normal; hyphenation is overflow-only.
    pub(crate) auto_phrase: bool,
    /// `overflow-wrap: break-word` — рвать слово, только если иначе не влезает.
    pub break_word: bool,
    /// `overflow-wrap: anywhere` — рвёт слово И при подсчёте размера по
    /// минимальному содержимому, в отличие от `break-word`.
    pub(crate) wrap_anywhere: bool,
    /// `direction: rtl` — основное направление абзаца.
    pub rtl: bool,
    /// `text-wrap: balance` — строки абзаца выравниваются по длине.
    pub(crate) balance: bool,
    /// `white-space: pre*` — пробелы сохраняются, в начале строки не срезаются.
    pub keep_spaces: bool,
    /// `line-break: normal` (1) / `loose` (2) — послабления UAX-14 для CJK
    /// (css-text-3 §5.2): разрыв перед малой каной и знаком долготы (класс
    /// CJ), в `loose` ещё и перед знаками повтора и между `…`.
    pub(crate) loose: u8,
    /// Язык куска — китайский или японский: часть послаблений §5.2 действует
    /// только «if the writing system is Chinese or Japanese».
    pub(crate) cjk_lang: bool,
}

/// Куда прижимать строку.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Мягкий перенос: разрешение разорвать слово, своей ширины он не имеет.
pub(super) const SOFT_HYPHEN: char = '\u{00ad}';

/// Знак обрыва строки по `line-clamp`.
pub(super) const ELLIPSIS: &str = "…";

/// Строка: что рисовать и сколько она занимает.
#[derive(Clone, Debug)]
pub(crate) struct Line {
    /// Float avoidance before this real line; excluded from the line count.
    pub(crate) clearance: gpui::Pixels,
    /// Байтовый отрезок исходного текста.
    pub(crate) range: std::ops::Range<usize>,
    /// Ширина без хвостовых пробелов — по ней идёт выключка.
    pub(crate) width: Pixels,
    /// Строка оборвана `line-clamp`: за её текстом рисуется многоточие.
    pub(crate) ellipsis: bool,
    /// Знак обрыва поставил `line-clamp` (block-ellipsis), а не
    /// `text-overflow`: у него свой знак (см. `line_mark`).
    pub(crate) clamped: bool,
    /// Усечение `text-overflow` по ВИДИМОМУ порядку (строка со смешанным
    /// направлением): ширина видимой части от начального края строки.
    /// Отрезок строки при этом целый — скрытые знаки отсекает маска.
    pub(crate) vis_cut: Option<Pixels>,
    /// Строка кончилась мягким переносом: за ней рисуется знак переноса.
    pub(crate) hyphen: bool,
    /// Отступ строки (`text-indent`). Отрицательный выводит строку за край.
    pub(crate) indent: Pixels,
}

/// `text-indent`: отступ первой строки блока.
///
/// Linear values retain their pixel and percentage terms. Rare comparisons use
/// the percentage word as an opaque arena slot, tagged in existing padding;
/// the paragraph's existing document context owns the shared expression.
#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub struct Indent {
    /// When true, `pct` contains an opaque document slot, never a float term.
    pub expression: bool,
    /// Абсолютная часть в точках; отрицательная выводит строку за край.
    pub px: f32,
    /// Доля ширины строки: `10%` — это `0.1`.
    pub pct: f32,
    /// `each-line`: отступ повторяется после каждого жёсткого разрыва.
    pub each_line: bool,
    /// `hanging`: отступ получают все строки, КРОМЕ той, что получила бы его.
    pub hanging: bool,
}

#[cfg(test)]
impl Line {
    /// Unclamped, unindented line fixture shared by paragraph geometry tests.
    pub(super) fn test(range: std::ops::Range<usize>, width: Pixels) -> Self {
        Self {
            clearance: gpui::px(0.0),
            range,
            width,
            ellipsis: false,
            clamped: false,
            vis_cut: None,
            hyphen: false,
            indent: gpui::px(0.0),
        }
    }
}

impl Indent {
    /// Attach a rare expression without enlarging the common linear value.
    pub fn nonlinear(
        mut self,
        expression: crate::style::values::value::LengthExpression,
        vcx: crate::values::ValueCx<'_>,
    ) -> Self {
        self.px = expression.evaluate(0.0).unwrap_or(0.0);
        self.pct = f32::from_bits(expression.document_slot(vcx));
        self.expression = true;
        self
    }

    pub(super) fn resolve(&self, basis: f32, vcx: Option<crate::values::ValueCx<'_>>) -> f32 {
        if self.expression {
            vcx.and_then(|vcx| {
                crate::style::values::value::LengthExpression::from_document_slot(
                    self.pct.to_bits(),
                    vcx,
                )
            })
            .and_then(|expression| expression.evaluate(basis))
            .unwrap_or(self.px)
        } else {
            self.px + self.pct * basis
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn math_length_percentages_text_indent_waits_for_inline_size() {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let expression = crate::style::values::value::LengthExpression::parse(
            "max(24px, calc(50% - 630px))",
            doc.values(),
        )
        .unwrap();
        let indent = Indent::default().nonlinear(expression, doc.frame_values());
        assert_eq!(size_of::<Indent>(), 12);
        assert_eq!(size_of::<crate::text::paragraph::Paragraph>(), 1600);
        println!("size_of: Indent=12 Paragraph=1600");
        assert_eq!(indent.resolve(0.0, Some(doc.values())), 24.0);
        assert_eq!(indent.resolve(2000.0, Some(doc.values())), 370.0);
        assert_eq!(indent.resolve(1000.0, Some(doc.values())), 24.0);
    }
}
