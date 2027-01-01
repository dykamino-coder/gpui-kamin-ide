//! Editor text keeps its wrapping contract; HTML explicitly opts into CSS rules.
use super::{Boundary, IndentAdjustment, LineFragment, LineWrapper, WrapBoundaryCandidate};
use crate::{Pixels, px};
use std::iter;
use unicode_segmentation::UnicodeSegmentation;

impl LineWrapper {
    /// Wrap editor text, including leading whitespace and whitespace-only lines, by the
    /// Unicode line breaking rules; a cluster of characters is never cut.
    pub fn wrap_line<'a>(
        &'a mut self,
        fragments: &'a [LineFragment],
        wrap_width: Pixels,
        indent_adjustment: IndentAdjustment,
    ) -> impl Iterator<Item = Boundary> + 'a {
        let mut width = px(0.);
        let mut first_non_whitespace_ix = None;
        let mut base_indent = None;
        let mut last_candidate_ix = 0;
        let mut last_candidate_width = px(0.);
        let mut last_wrap_ix = 0;
        let mut index = 0;
        let mut text = String::new();
        for fragment in fragments {
            match fragment {
                LineFragment::Text {
                    text: fragment_text,
                } => text.push_str(fragment_text),
                // This placeholder keeps inline elements attached to adjacent words
                LineFragment::Element { len_utf8, .. } => {
                    text.extend(iter::repeat_n('a', *len_utf8));
                }
            }
        }
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(&text)
            .map(|(index, _)| index)
            .collect();
        let mut break_indices = breaks.into_iter().peekable();
        let graphemes: Vec<usize> = text
            .grapheme_indices(true)
            .map(|(index, _)| index)
            .collect();
        let mut grapheme_indices = graphemes.into_iter().peekable();
        let mut grapheme_index = 0;
        let mut width_before_grapheme = px(0.);
        let mut candidates = fragments
            .iter()
            .flat_map(move |fragment| fragment.wrap_boundary_candidates());
        iter::from_fn(move || {
            for candidate in candidates.by_ref() {
                let ix = index;
                index += candidate.len_utf8();
                while grapheme_indices
                    .next_if(|position| *position < ix)
                    .is_some()
                {}
                let is_grapheme_boundary = grapheme_indices.next_if_eq(&ix).is_some();
                if is_grapheme_boundary {
                    grapheme_index = ix;
                    width_before_grapheme = width;
                }
                if break_indices.next_if_eq(&ix).is_some()
                    && is_grapheme_boundary
                    && first_non_whitespace_ix.is_some()
                {
                    last_candidate_ix = ix;
                    last_candidate_width = width;
                }
                let item_width = match candidate {
                    WrapBoundaryCandidate::Char { character: c } => {
                        if c == '\n' {
                            continue;
                        }

                        if c != ' ' && first_non_whitespace_ix.is_none() {
                            first_non_whitespace_ix = Some(ix);
                        }

                        self.width_for_char(c)
                    }
                    WrapBoundaryCandidate::Element {
                        width: element_width,
                        ..
                    } => {
                        if first_non_whitespace_ix.is_none() {
                            first_non_whitespace_ix = Some(ix);
                        }

                        element_width
                    }
                };

                width += item_width;
                if width > wrap_width && grapheme_index > last_wrap_ix {
                    let wrap_at_candidate = last_candidate_ix > last_wrap_ix
                        && width - last_candidate_width <= wrap_width;

                    let carried_width = if wrap_at_candidate {
                        width - last_candidate_width
                    } else {
                        width - width_before_grapheme
                    };

                    // Compute base indentation from the first non-whitespace character on the line
                    // and retain it for all subsequent wrap rows. If the line begins with leading
                    // whitespace that wraps before any non-whitespace character (or is all whitespace),
                    // base_indent remains None so continuation rows within the leading whitespace
                    // do not receive ExtraColumns indentation and degrade into cascading short rows.
                    if base_indent.is_none() {
                        if let Some(first_non_whitespace_ix) = first_non_whitespace_ix {
                            base_indent =
                                Some(Self::MAX_INDENT.min(
                                    first_non_whitespace_ix.saturating_sub(last_wrap_ix) as u32,
                                ));
                        }
                    }

                    let next_indent = match indent_adjustment {
                        IndentAdjustment::NoIndent => 0,
                        IndentAdjustment::SameIndent => base_indent.unwrap_or(0),
                        IndentAdjustment::ExtraColumns(extra) => {
                            if let Some(base_indent) = base_indent {
                                let candidate = base_indent.saturating_add(extra);
                                let candidate_indent_width = self.width_for_char(' ') * candidate as f32;
                                // Reserve headroom for any carried suffix from an earlier word boundary
                                // (and at least 2 columns for a full-width character) so the continuation
                                // line does not immediately exceed wrap width.
                                let min_headroom = carried_width.max(self.width_for_char(' ') * 2.0);
                                if candidate_indent_width + min_headroom > wrap_width {
                                    0
                                } else {
                                    Self::MAX_INDENT.min(candidate)
                                }
                            } else {
                                0
                            }
                        }
                    };

                    if wrap_at_candidate {
                        last_wrap_ix = last_candidate_ix;
                        width -= last_candidate_width;
                        width_before_grapheme -= last_candidate_width;
                    } else {
                        // An oversized grapheme stays intact, even if it exceeds the line width.
                        last_wrap_ix = grapheme_index;
                        width -= width_before_grapheme;
                        width_before_grapheme = px(0.);
                    }
                    last_candidate_ix = 0;

                    let indent_width = self.width_for_char(' ') * next_indent as f32;
                    width += indent_width;
                    width_before_grapheme += indent_width;

                    return Some(Boundary::new(last_wrap_ix, next_indent));
                }
            }

            None
        })
    }

    /// Wrap HTML text with hanging spaces and CSS no-break punctuation/glue.
    pub fn wrap_line_css<'a>(
        &'a mut self,
        fragments: &'a [LineFragment],
        wrap_width: Pixels,
    ) -> impl Iterator<Item = Boundary> + 'a {
        // Отступ продолжения — как прежде (до upstream `IndentAdjustment`):
        // ведущие пробелы строки.
        self.wrap_css_line(fragments, wrap_width, IndentAdjustment::SameIndent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{TestAppContext, TestDispatcher, font};

    #[test]
    fn editor_spaces_wrap_but_css_spaces_hang() {
        let cx = TestAppContext::build(TestDispatcher::new(0), None);
        let id = cx.text_system().resolve_font(&font(".ZedMono"));
        let mut wrapper = LineWrapper::new(id, px(16.), cx.text_system().clone());
        let fragments = [LineFragment::text("                            ")];
        assert_eq!(
            wrapper
                .wrap_line(&fragments, px(72.), IndentAdjustment::default())
                .collect::<Vec<_>>(),
            vec![
                Boundary::new(7, 0),
                Boundary::new(14, 0),
                Boundary::new(21, 0)
            ]
        );
        assert!(wrapper.wrap_line_css(&fragments, px(72.)).next().is_none());
    }

    #[test]
    fn css_punctuation_does_not_change_editor_word_classification() {
        // upstream отнёс `)` и `!` к словесным и для редактора (UAX #14 LB13),
        // поэтому проверяются знаки, которые у редактора остались разрывом.
        for c in ['/', '?', '\u{2060}'] {
            assert!(!LineWrapper::is_word_char(c));
            assert!(LineWrapper::is_css_word_char(c));
        }
    }
}
