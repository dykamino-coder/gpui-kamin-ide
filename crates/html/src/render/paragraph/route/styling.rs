//! Знаки двунаправленности и стили первой буквы и строки.

use crate::style::computed::{BoxStyle, Computed};
use crate::text::inline;

#[allow(clippy::too_many_arguments)]
pub(crate) fn style_pieces(
    mut pieces: Vec<inline::Piece>,
    inherited: &BoxStyle,
    first_line_at: usize,
    first_line: &Computed,
    fonts: &crate::text::text_fonts::TextFonts,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<inline::Piece> {
    // Свой `unicode-bidi` у самого абзаца знаками не обрамлялся: их ставит
    // сборка КУСКОВ, а корень абзаца куском не бывает. Из-за этого
    // `bidi-override` на блоке не действовал вовсе (`pre-wrap-align-*-003`:
    // строки шли в исходном порядке вместо перевёрнутого).
    // Только ОТМЕНА и ИЗОЛЯЦИЯ: своё направление письма абзац и так знает —
    // оно уходит в основной уровень разбора двунаправленности.
    // Абзац без текста, из одних атомов (U+FFFC — нейтральные, UAX #9 N1/N2), от знаков
    // изоляции порядка не меняет, а знаки — текстовые куски — уводили её с
    // пути атомов: inline-block'и `dir=rtl`-блока (HTML `[dir] { unicode-bidi:
    // isolate }`) шли слева направо (`anchor-position-005`).
    let own_bidi = inherited.reset_cascade.bidi_override == Some(true)
        || (inherited.reset_cascade.bidi_isolate == Some(true)
            && pieces
                .iter()
                .any(|p| matches!(p, inline::Piece::Text { text, .. } if !crate::dom::whitespace::blank_text(text))));
    let marks = if own_bidi {
        inline::bidi_marks(inherited, inherited)
    } else {
        (None, None)
    };
    if let (Some(open), Some(close)) = marks {
        pieces.insert(
            0,
            inline::Piece::Text {
                text: open.to_string(),
                style: {
                    let mut style = inherited.clone();
                    style.reset_context.inline_control = true;
                    style
                },
            },
        );
        pieces.push(inline::Piece::Text {
            text: close.to_string(),
            style: {
                let mut style = inherited.clone();
                style.reset_context.inline_control = true;
                style
            },
        });
        // Жёсткий разрыв ЗАКАНЧИВАЕТ абзац разбора двунаправленности, и знак
        // отмены за ним уже не действует: его приходится ставить заново на
        // каждой строке (`pre-wrap-align-*-003`: перевёрнутой выходила только
        // первая строка).
        let again = format!("{close}\n{open}");
        for piece in pieces.iter_mut() {
            if let inline::Piece::Text { text, .. } = piece
                && text.contains('\n')
            {
                *text = text.replace('\n', &again);
            }
        }
    }
    if first_line_at > 0 {
        let bytes = crate::render::first_line_text::text_offset(&pieces, first_line_at);
        pieces = inline::style_first_line(pieces, bytes, first_line, inherited);
    }
    // Буквица: первая буква абзаца — свой кусок со своим стилем. Кегль куска
    // доезжает до прогона (патч GPUI), поэтому она может быть крупнее строки.
    // Слой с `initial-letter` сюда не доходит: такая буквица уже ушла
    // плавающим узлом (`initial_letter_float`), и следующая буква абзаца не
    // должна стать второй буквицей с кеглем слоя.
    if let Some(first) = inherited
        .reset_text_box
        .first_letter
        .as_deref()
        .filter(|f| f.reset_text_box.initial_letter.is_none())
    {
        pieces = inline::split_first_letter(pieces, first, fonts, vcx);
    }
    pieces
}

#[cfg(test)]
mod segment_break;
