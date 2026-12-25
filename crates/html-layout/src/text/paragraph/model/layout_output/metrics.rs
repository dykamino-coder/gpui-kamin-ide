//! Own font area and edges of an inline box, separate from the line strut.

use crate::{
    layout::{fragment::flow::InlineMetrics, options::RenderOpts},
    style::computed::BoxStyle,
    text::metrics,
};

pub(super) fn of(style: &BoxStyle, opts: &RenderOpts) -> InlineMetrics {
    let size = style.used_font(opts.base_size(), opts.cx.vcx()).size_px;
    let family = style.inh.font.font_family.clone().unwrap_or_else(|| {
        if style.inh.font.monospace == Some(true) {
            metrics::mono_family_for(style.inh.text_flow.lang.as_deref(), opts.cx.vcx()).to_string()
        } else {
            String::new()
        }
    });
    let (ascent, descent, _) =
        metrics::vmetrics_px(&family, size, opts.cx.text_fonts(), opts.cx.vcx());
    InlineMetrics {
        ascent,
        descent,
        edges: style.inline_decoration.physical_padding.unwrap_or_default(),
        rtl: style.wm().rtl(),
    }
}
