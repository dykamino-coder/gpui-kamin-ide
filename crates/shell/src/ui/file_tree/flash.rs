//! Вспышка строки, которую нашёл Locate: `treeFlash 0.9s ease-out 1`,
//! акцент 40 % → прозрачный.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnimationExt as _, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(super) fn flash(id: &str, seq: u64, p: &Palette) -> impl IntoElement + use<> {
    let accent = rgba(p.accent_primary);
    div()
        .absolute()
        .inset_0()
        .rounded(px(m::RADIUS_XS))
        .with_animation(
            SharedString::from(format!("{id}-{seq}")),
            gpui::Animation::new(std::time::Duration::from_millis(
                kamin_metrics::controls::MOTION_LOCATE,
            )),
            move |d, delta| {
                let mut c = accent;
                c.a = 0.40 * (1.0 - delta);
                d.bg(c)
            },
        )
}
