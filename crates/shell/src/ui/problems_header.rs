//! Шапка панели Problems: счётчики ошибок и предупреждений, фильтры.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::pane;
use crate::ui::problem_filters::count_btn;
use gpui::prelude::*;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn header(
    alone: bool,
    errors: usize,
    warnings: usize,
    filter: Option<u8>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Div {
    let count = |severity: u8, icon, count, ink, tip| {
        count_btn(
            severity,
            icon,
            count,
            filter == Some(severity),
            ink,
            tip,
            tx,
            p,
        )
    };
    pane::tool_head(alone, p)
        .relative()
        .child(crate::probe::registry::probe_area("problems-header"))
        .child(pane::title("Problems", p))
        .child(count(
            0,
            "circle-x",
            errors,
            rgba(p.accent_red),
            "Filter errors",
        ))
        .child(count(
            1,
            "triangle-alert",
            warnings,
            rgba(p.accent_yellow),
            "Filter warnings",
        ))
}
