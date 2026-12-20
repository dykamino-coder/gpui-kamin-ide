//! Направление и интервалы текста при настройке абзаца.

use crate::layout::options::RenderOpts;
use crate::layout::writing_mode::native_vertical;
use crate::render::paragraph::edges::in_edge;
use crate::style::computed::BoxStyle;
use crate::text::inline;
use gpui::px;

#[allow(clippy::too_many_arguments)]
pub(crate) fn paragraph_spans(
    para: crate::text::paragraph::Paragraph,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    pieces: &[inline::Piece],
    edges: &[(std::ops::Range<usize>, bool, f32)],
    biggest: f32,
    line: gpui::Pixels,
    kept_decor: Option<std::rc::Rc<gpui::TextStyle>>,
) -> crate::text::paragraph::Paragraph {
    para
        // Preserve wrapping, direction and the sideways alphabetic baseline.
        .opaque_background(inherited)
        .reversed_lines(
            crate::render::paragraph::paragraph_style(inherited).lines_reversed == Some(true),
        )
        .vertical(
            inherited.reset_context.para_vertical.is_some(),
            inherited.reset_context.para_vertical == Some(true),
        )
        .ortho_limit(inherited.tree.ortho_limit.map(px))
        .vertical_central_baseline(!inherited.wm().alphabetic_baseline())
        .rotated_central(rotated_central(inherited))
        .vertical_counter_clockwise(
            inherited.reset_context.para_vertical == Some(false) && inherited.wm().sideways(),
        )
        .vertical_inline_constraint(
            inherited.tree.orthogonal_inline,
            native_vertical::keyword(inherited),
        )
        .plaintext(
            inherited
                .reset_cascade
                .bidi_plaintext
                .unwrap_or(false)
                .then(|| {
                    inherited
                        .inh
                        .text_flow
                        .text_align
                        .unwrap_or(crate::style::computed::TextAlign::Start)
                })
                .filter(|a| {
                    matches!(
                        a,
                        crate::style::computed::TextAlign::Start
                            | crate::style::computed::TextAlign::End
                    )
                }),
        )
        .spans(inline::wrap_spans(pieces, inherited))
        .word_spans(inline::word_spans(pieces, biggest, opts.cx.vcx()))
        // Автозазоры идут ПЕРВЫМИ: поиск диапазона берёт первое
        // попадание, и зазор обязан перебить трекинг всего куска.
        .letter_spans({
            let auto = inline::autospace_spans(pieces, biggest, opts.cx.vcx());
            let letters = inline::letter_spans(pieces, biggest, opts.cx.vcx());
            // Gaps re-paired by bidi reordering go first (first match wins).
            // They replace tracking only: an autospace gap stays in charge.
            let mut bidi = inline::bidi_letter_spans(
                pieces,
                inherited.wm().rtl(),
                inline::block_letter_spacing(inherited, biggest, opts.cx.vcx()),
                &letters,
            );
            bidi.retain(|(r, _)| !auto.iter().any(|(a, _)| a.contains(&r.start)));
            bidi.extend(auto);
            bidi.extend(letters);
            bidi
        })
        .shift_spans({
            let mut v = inline::shift_spans(
                pieces,
                biggest,
                f32::from(line),
                opts,
                rotated_central(inherited).then(|| {
                    let family = inherited.inh.font.font_family.clone().unwrap_or_default();
                    let size = crate::render::paragraph::own_size(inherited, opts);
                    let (a, d, _) = crate::text::metrics::vmetrics_px(
                        &family,
                        size,
                        opts.cx.text_fonts(),
                        opts.cx.vcx(),
                    );
                    (a - d) / 2.0
                }),
                inherited.inh.text_flow.vertical_align,
            );
            v.retain(|(r, _)| !in_edge(edges, r));
            v
        })
        .lh_spans({
            let mut v = inline::line_height_spans(
                pieces,
                inherited,
                biggest,
                crate::text::metrics::normal_line(
                    &inherited.inh.font.font_family.clone().unwrap_or_default(),
                    opts.cx.text_fonts(),
                    opts.cx.vcx(),
                ),
                opts.cx.text_fonts(),
                opts.cx.vcx(),
            );
            v.retain(|(r, _)| !in_edge(edges, r));
            v
        })
        // Знаки акцента рисует и повёрнутый абзац вертикального письма: он
        // набран горизонтально, и сторону знака переводит `emphasis_spans`
        // (`text-emphasis-line-height-003*/004*`).
        .emph_spans(inline::emphasis_spans(
            pieces,
            biggest,
            crate::text::metrics::normal_line(
                &inherited.inh.font.font_family.clone().unwrap_or_default(),
                opts.cx.text_fonts(),
                opts.cx.vcx(),
            ),
            (inherited.turned_line() || inherited.wm().vertical())
                .then(|| inherited.wm().sideways_lr()),
            opts.cx.ruby.layers.as_ref(),
            opts.cx.text_fonts(),
            opts.cx.vcx(),
        ))
        // Линии украшений рисует сам абзац (css-text-decor-3 §2); у
        // повёрнутого — прежний путь набора.
        .decorations(
            pieces,
            &opts.text,
            inherited.self_node,
            kept_decor,
            opts.cx.vcx(),
        )
}

/// Rotated vertical line set with a central dominant baseline (mixed/upright).
pub(super) fn rotated_central(inherited: &crate::style::computed::BoxStyle) -> bool {
    inherited.turned_line() && !inherited.wm().alphabetic_baseline()
}

/// Relative offsets are physical (CSS 2.1 §9.4.3), but a rotated vertical line
/// is typeset horizontally and turned afterwards (css-writing-modes-4 §7.1),
/// so the offset must be expressed in the pre-rotation frame: a clockwise turn
/// sends the line axis (+x) to screen-down and the block axis (+y) to
/// screen-left; `sideways-lr` turns the other way.
// Rotation preserves each span's text range and two-axis displacements.
#[allow(clippy::type_complexity)]
pub(super) fn rotate_rel_spans(
    spans: Vec<(std::ops::Range<usize>, (f32, f32), (f32, f32))>,
    inherited: &crate::style::computed::BoxStyle,
) -> Vec<(std::ops::Range<usize>, (f32, f32), (f32, f32))> {
    if !inherited.turned_line() {
        return spans;
    }
    let turn = |d: (f32, f32)| crate::text::inline::to_rotated_frame(inherited.line_wm(), d);
    spans
        .into_iter()
        .map(|(r, d, b)| (r, turn(d), turn(b)))
        .collect()
}
