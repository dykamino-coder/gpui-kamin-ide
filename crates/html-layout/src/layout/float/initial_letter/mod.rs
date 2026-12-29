//! CSS Inline 3 initial-letter sizing and baseline placement for a selected box.

use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Computed};
use crate::style::values::value::Len;
use crate::text::text_box::normal_fraction;

mod leading;
pub(super) use leading::inline_float_host;
pub(crate) use leading::px_margin_w;
pub(super) use leading::split_leading_float;

pub(crate) struct Placement {
    pub size: f32,
    pub height: f32,
    pub offset: f32,
    pub raise: u32,
}

/// The target cap height spans the paragraph cap and N - 1 line advances.
pub(crate) fn size(
    style: &Computed,
    parent: &BoxStyle,
    inherited: &Computed,
    opts: &RenderOpts,
) -> Option<Placement> {
    let (size_lines, sink) = style.reset_text_box.initial_letter?;
    let first = crate::style::cascade::inherit::inherit_unpainted(parent, style, opts.cx.vcx());
    let vert = inherited.wm().vertical();
    let sideways = inherited.wm().sideways();
    let font_px = match inherited.inh.font.font_size {
        Some(Len::Px(v)) => v,
        _ => opts.base_size(),
    };
    let family = inherited.inh.font.font_family.clone().unwrap_or_default();
    let (asc, desc, cap) =
        crate::text::metrics::vmetrics_px(&family, font_px, opts.cx.text_fonts(), opts.cx.vcx());
    let line = match inherited.inh.font.line_height {
        Some(Len::Px(v)) => v,
        Some(Len::Pct(k)) | Some(Len::Em(k)) => k * font_px,
        _ => crate::text::metrics::normal_px(
            normal_fraction(inherited, opts),
            font_px,
            opts.cx.text_fonts(),
        ),
    };
    let letter_family = first
        .inh
        .font
        .font_family
        .clone()
        .unwrap_or_else(|| family.clone());
    let (_, _, cap_frac) =
        crate::text::metrics::vmetrics_px(&letter_family, 1.0, opts.cx.text_fonts(), opts.cx.vcx());
    if cap_frac <= 0.0 || line <= 0.0 {
        return None;
    }
    let want_cap = (size_lines - 1.0) * line + cap;
    let letter_px = want_cap / cap_frac;
    let (l_asc, l_desc, _) = crate::text::metrics::vmetrics_px(
        &letter_family,
        letter_px,
        opts.cx.text_fonts(),
        opts.cx.vcx(),
    );
    let box_h = l_asc + l_desc;
    let half_leading = (line - (asc + desc)) / 2.0;
    let rows = size_lines.ceil() as u32;
    let top = if rows < sink {
        line * sink as f32 - box_h
    } else if vert && !sideways {
        (size_lines * line - box_h) / 2.0
    } else {
        size_lines * line - l_asc - (desc + half_leading)
    };
    Some(Placement {
        size: letter_px,
        height: box_h,
        offset: top,
        raise: rows.saturating_sub(sink),
    })
}
