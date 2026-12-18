//! Меню новой сессии с общей политикой размещения оболочки.
use crate::host_link::ShellEvent;
use crate::ui::shadows::dropdown;
use crate::ui::{activate::Activate, focus_ring::FocusRing};
use gpui::prelude::*;
pub(crate) fn new_session_menu(
    nx: f32,
    ny: f32,
    vw: f32,
    vh: f32,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &kamin_theme::Palette,
) -> gpui::AnyElement {
    let anchor =
        crate::probe::registry::bounds_of("new-session").unwrap_or([nx - 8.0, ny, 24.0, 12.0]);
    let frame = super::popover::placement::fit(
        [anchor[0] + 100.0, anchor[1], 0.0, anchor[3]],
        [200.0, 90.0],
        [vw, vh],
        super::popover::placement::Side::Below,
        4.0,
    );
    let item = |id: &'static str,
                glyph: &'static str,
                label: &'static str,
                ev: ShellEvent,
                tx: smol::channel::Sender<ShellEvent>,
                p: &kamin_theme::Palette| {
        let hb = {
            let mut c = crate::colors::rgba(p.text_primary);
            c.a = 0.10;
            c
        };
        gpui::div()
            .id(id)
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(gpui::px(kamin_metrics::SPACE_2))
            .px(gpui::px(kamin_metrics::SPACE_2))
            .py(gpui::px(6.0))
            .rounded(gpui::px(kamin_metrics::RADIUS_SM))
            .text_size(gpui::px(kamin_metrics::FS_SM))
            .whitespace_nowrap()
            .text_color(crate::colors::rgba(p.text_secondary))
            .cursor_pointer()
            .hover(move |s| s.bg(hb).text_color(crate::colors::rgba(p.text_primary)))
            .on_press(move |_, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ev.clone());
            })
            .child(crate::ui::icon::codicon(glyph, 14.0))
            .child(label)
            .focus_ring(
                id,
                kamin_metrics::RADIUS_SM,
                crate::colors::rgba(p.accent_primary),
            )
    };
    gpui::div()
        .id("new-session-menu")
        .occlude()
        .map(|d| frame.apply(d, [0.0; 2]))
        .flex()
        .flex_col()
        .p(gpui::px(kamin_metrics::SPACE_1))
        .rounded(gpui::px(kamin_metrics::RADIUS_MD))
        .bg(crate::colors::rgba(p.bg_surface))
        .border_1()
        .border_color({
            let mut c = crate::colors::rgba(p.text_primary);
            c.a = 0.06;
            c
        })
        .shadow(dropdown())
        .child(item(
            "ns-folder",
            "\u{eaf7}", // codicon-folder-opened
            "New session (folder…)",
            ShellEvent::NewSessionInFolderPrompt,
            tx.clone(),
            p,
        ))
        .child(item(
            "ns-empty",
            "\u{ebb5}", // codicon-circle-large-outline
            "No folder session",
            ShellEvent::NewEmptySession,
            tx.clone(),
            p,
        ))
        .into_any_element()
}
