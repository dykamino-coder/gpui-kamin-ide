//! Пассивные слои: живой тултип, тосты, hover-пилюля.

use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::div;
use gpui::prelude::*;

use crate::ui::overlay_cover::OverlayLayer;

pub(crate) fn add_passive(
    mut layer: OverlayLayer,
    r: &RootView,
    p: &'static kamin_theme::Palette,
    tx: &smol::channel::Sender<ShellEvent>,
    vw: f32,
    vh: f32,
) -> OverlayLayer {
    // Живой тултип рисует overlay_stack ПОСЛЕДНИМ ребёнком: тултип элемента
    // ВНУТРИ поповера/меню обязан лечь поверх самого поповера (скрин юзера:
    // подсказка кнопки layout-поповера пряталась под его картой).
    if !r.toasts.is_empty() {
        // Beside the right rail and above the status bar. The box has the width
        // of a card and is as high as the cards: the free place above them takes
        // no presses (`ui::overlay_cover`).
        const RIGHT: f32 = 64.0;
        const BOTTOM: f32 = 42.0;
        let width = crate::ui::toasts::TOAST_MAX_W;
        layer = layer.child(
            div()
                .absolute()
                .left(gpui::px((vw - RIGHT - width).max(8.0)))
                .bottom(gpui::px(BOTTOM))
                .max_h(gpui::px((vh - BOTTOM - 8.0).max(0.0)))
                .w(gpui::px(width))
                .flex()
                .flex_col()
                .justify_end()
                // A narrow card stands at the right edge.
                .items_end()
                .child(crate::ui::toasts::toasts(&r.toasts, &r.toast_timers, tx, p)),
        );
    }

    // Пилюля только по якорю ТОЙ ЖЕ строки и никогда для строки в inline
    // rename: инпут не должен быть перекрыт actions overlay.
    if let Some(hp) = r.hover_pill.clone()
        && r.renaming_session.as_deref() != Some(hp.as_str())
        && let Some(a) = crate::ui::sessions_list::anchor_for(&hp)
    {
        // Hover-пилюля строки сессии/группы (fly-out за сайдбар → поверх
        // вебвью возможен только в overlay)
        // (пилюля, её ширина для клампа)
        let inner: Option<(gpui::AnyElement, f32)> = if let Some(pid) = hp.strip_prefix("grp:") {
            r.sessions.as_ref().and_then(|snap| {
                snap.projects.iter().find(|pr| pr.id == pid).map(|pr| {
                    let count = snap.sessions.iter().filter(|s| s.project_id == pid).count();
                    let folder = pr.folder_path.as_deref();
                    let name = crate::ui::sessions_list::project_name(folder);
                    (
                        crate::ui::sessions_list::project_actions_pill(
                            pid, &name, folder, count, tx, p,
                        ),
                        crate::ui::sessions_list::project_actions_pill_width(
                            folder.is_some_and(|f| !f.is_empty()),
                        ),
                    )
                })
            })
        } else {
            r.sessions.as_ref().and_then(|snap| {
                snap.sessions.iter().find(|s| s.id == hp).map(|s| {
                    // rename + [disconnect у открытой] + delete
                    let n = if s.open { 3.0 } else { 2.0 };
                    (
                        crate::ui::sessions_list::session_actions_pill(s, tx, p),
                        // buttons + gaps + padding 3×2 + border 1×2
                        n * 24.0 + (n - 1.0) * 2.0 + 8.0,
                    )
                })
            })
        };
        if let Some((inner, pill_w)) = inner {
            layer = layer.child(crate::ui::sessions_list::overlay_pill(
                inner,
                a,
                (vw, vh),
                pill_w,
                &hp,
                tx,
            ));
        }
    }
    layer
}
