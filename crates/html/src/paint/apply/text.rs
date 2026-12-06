//! Текст: шрифт, цвет, выравнивание (apply_text).

use crate::defaults::MEDIUM_FONT_SIZE_PX;
use crate::style::computed::FontCx;
use crate::style::computed::TextAlign;
use crate::style::values::value::Len;
use crate::values::ValueCx;
use gpui::{Div, Styled, px, relative};

/// Текстовые свойства коробки: шрифт, кегль, цвет, начертание.
///
/// Открыта наружу для маркера списка: он рисуется отдельной коробкой и
/// свойства пункта сам не получает.
pub fn apply_text(
    mut d: Div,
    c: &crate::style::computed::BoxStyle,
    ink: Option<crate::style::values::value::Color>,
    decorations: bool,
    vcx: ValueCx<'_>,
) -> Div {
    // Оформление текста нужно и на блоке: в ветке «строка из кусков» текст
    // рисуется обычными `div`, и подчёркивание, живущее только в прогонах,
    // там пропадало.
    if decorations && c.underline() {
        d.style().text.underline = Some(gpui::UnderlineStyle {
            thickness: px(1.),
            color: ink.map(|col| col.to_hsla()),
            wavy: false,
        });
    }
    if decorations && c.line_through() {
        d.style().text.strikethrough = Some(gpui::StrikethroughStyle {
            thickness: px(1.),
            color: ink.map(|col| col.to_hsla()),
        });
    }
    // Возможности шрифта: капитель, старостильные цифры, ширина начертания —
    // всё это таблицы OpenType, и GPUI умеет их включать.
    // Семейство и возможности — общие у коробок с теми же унаследованными группами
    // (`DocumentValues::used_face`): коробка берёт готовое, а не выводит заново.
    let face = vcx.doc.used_face(c);
    let has_family = face.family.is_some();
    if let Some(family) = face.family {
        // Имя из разметки — придуманное (`@font-face`): в набор обязано уйти
        // имя, под которым файл знает система шрифтов. Без подмены весь
        // текст, идущий гpui-раскладкой (не резчиком), набирался подменным
        // системным шрифтом.
        d = d.font_family(family);
    }
    if let Some(pct) = c.inh.font.font_stretch {
        d.style().text.font_stretch = Some(gpui::FontStretch::from_percent(pct));
    }
    if !face.features.is_empty() {
        d.style().text.font_features = Some(gpui::FontFeatures(face.features));
    }
    if let Some(col) = ink {
        d = d.text_color(col.to_hsla());
    }
    if c.inh.font.font_size.is_some() {
        d = d.text_size(px(c.used_font(MEDIUM_FONT_SIZE_PX, vcx).size_px));
    }
    if let Some(w) = c.inh.font.font_weight {
        d = d.font_weight(gpui::FontWeight(w as f32));
    }
    if c.inh.font.italic == Some(true) {
        d = d.italic();
    }
    if let Some(lh) = c.inh.font.line_height {
        d = match lh {
            Len::Px(v) => d.line_height(px(v)),
            Len::Pct(mult) => d.line_height(px(c
                .numeric_line_px(MEDIUM_FONT_SIZE_PX)
                .unwrap_or(mult * MEDIUM_FONT_SIZE_PX))),
            l @ (Len::Em(_) | Len::EmPx(..) | Len::Ch(_) | Len::Ic(_) | Len::Ex(_)) => d
                .line_height(px(l
                    .to_px(None, FontCx::FALLBACK, vcx)
                    .unwrap_or(MEDIUM_FONT_SIZE_PX))),
            Len::Lh(k) | Len::LhPx(k, _) => d.line_height(relative(k)),
            // Окно на этом шаге неизвестно (узел вне сборщика дерева):
            // запасная трактовка — доля, как у `len_to_gpui`.
            Len::Vw(k) | Len::Vh(k) => d.line_height(relative(k)),
            // `anchor()` в `line-height` не бывает (css-anchor-position-1 §anchor-fn:
            // только вставки) — как незнакомая длина, без сдвига.
            Len::Calc(_)
            | Len::Math(_)
            | Len::Auto
            | Len::MinContent
            | Len::MaxContent
            | Len::FitContent
            | Len::Anchor(_) => d,
        };
    }
    if c.inh.text_flow.nowrap == Some(true) {
        d = d.whitespace_nowrap();
    }
    // Выравнивание текста разбиралось, но до элемента не доходило — поле
    // оставалось мёртвым, и `text-align: center` не делал ничего.
    match c.inh.text_flow.text_align {
        Some(TextAlign::Center) => d = d.text_center(),
        Some(TextAlign::Right) => d = d.text_right(),
        Some(TextAlign::Left) => d = d.text_left(),
        Some(TextAlign::Justify) => d = d.text_align(gpui::TextAlign::Justify),
        // Логические края — по НАПРАВЛЕНИЮ ПИСЬМА: `end` при rtl — левый
        // край (text-align-end-001: текст уходил вправо).
        Some(TextAlign::Start) => {
            d = if c.wm().rtl() {
                d.text_right()
            } else {
                d.text_left()
            }
        }
        Some(TextAlign::End) => {
            d = if c.wm().rtl() {
                d.text_left()
            } else {
                d.text_right()
            }
        }
        None => {}
    }
    if !has_family && c.inh.font.monospace == Some(true) {
        d = d.font_family(crate::text::metrics::mono_family_for(
            c.inh.text_flow.lang.as_deref(),
            vcx,
        ));
    }
    if let Some(Len::Px(v)) = c.inh.text_flow.letter_spacing {
        d = d.letter_spacing(px(v));
    }
    // `text-overflow: ellipsis` действует на БЛОК-КОНТЕЙНЕРЕ с overflow,
    // отличным от visible (css-overflow-3 §text-overflow) — слитый стиль
    // растаскивал его на текстовые куски, и «…» дорисовывался даже там,
    // где текст помещался.
    if c.reset_text_box.ellipsis == Some(true)
        && c.reset_box_layout
            .overflow_x
            .is_some_and(|o| o != crate::style::computed::Overflow::Visible)
    {
        // Строковый маркер `text-overflow: "…текст…"` рисуется вместо
        // многоточия (css-overflow-4): gpui умеет любой текст усечения.
        d = match &c.reset_text_box.overflow_marker {
            Some(m) => d.text_overflow(gpui::TextOverflow::Truncate(m.clone().into())),
            None => d.text_ellipsis(),
        };
    }
    d
}
