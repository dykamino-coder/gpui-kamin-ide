//! Дропдаун профилей у кнопки «+» терминала (PowerShell / cmd / Git Bash).

use crate::events::TermEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::popover::placement::{Side, fit};

/// Минимальная ширина меню — от неё считается кламп по вьюпорту.
const MENU_MIN_W: f32 = 240.0;

/// Коробка меню шеллов, спозиционированная относительно кнопки «+».
pub(crate) fn shell_menu(
    default_shell: Option<&str>,
    active: Option<u64>,
    skip: bool,
    viewport_w: f32,
    viewport_h: f32,
    p: &'static Palette,
    tx: &Sender<ShellEvent>,
) -> gpui::Stateful<gpui::Div> {
    let anchor =
        crate::probe::registry::bounds_of("term-add-btn").unwrap_or([0.0, 0.0, 30.0, 30.0]);
    let frame = fit(
        anchor,
        [
            MENU_MIN_W,
            crate::term::profiles().len().max(1) as f32 * 34.0 + 78.0,
        ],
        [viewport_w, viewport_h],
        Side::Below,
        6.0,
    );
    let mut menu = div()
        .id("term-shell-menu")
        .occlude()
        .map(|d| frame.apply(d, [0., 0.]))
        .flex()
        .flex_col()
        .gap(px(1.0))
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .shadow(crate::ui::shadows::dropdown())
        // `max-height: calc(100vh - 16px); overflow-y: auto`
        .font_family(crate::root::UI_FONT);
    if crate::term::profiles().is_empty() {
        // `.menuEmpty` — 8/12, fs-sm, text-muted
        menu = menu.child(
            div()
                .flex_shrink_0()
                .px(px(m::SPACE_3))
                .py(px(m::SPACE_2))
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_muted))
                .child("No shells discovered"),
        );
    }
    for prof in crate::term::profiles() {
        let is_default = default_shell == Some(prof.id.as_str());
        // `.menuRow { display: flex; gap: 2 }`
        menu = menu.child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(2.0))
                .child(profile_row(prof, is_default, tx, p))
                .child(default_star(prof, is_default, tx, p)),
        );
    }
    let row = |name: &'static str, label: &'static str, event: TermEvent| {
        let tx = tx.clone();
        div()
            .id(name)
            .cursor_pointer()
            .flex_shrink_0()
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .hover(move |s| s.bg(tint(rgba(p.text_primary), 0.10)))
            .child(label)
            .on_press(move |_, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Term(event.clone()));
            })
            .focus_ring(name, m::RADIUS_SM, rgba(p.accent_primary))
    };
    if let Some(id) = active {
        menu = menu.child(row("term-paste", "Paste", TermEvent::TermPaste(id)));
    }
    let label = if skip {
        "✓ Don't ask before multiline paste"
    } else {
        "Don't ask before multiline paste"
    };
    menu.child(row(
        "term-paste-warning",
        label,
        TermEvent::TermSkipPasteWarning(!skip),
    ))
}

/// `.menuItem` — отдельная кнопка внутри строки: `flex: 1`, padding 8/12,
/// ховер ТОЛЬКО на ней; звезда живёт снаружи (у нас она была
/// внутри и уезжала на 17.6 от края).
fn profile_row(
    prof: &crate::term::ShellProfile,
    is_default: bool,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> gpui::AnyElement {
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let open_tx = tx.clone();
    let id = prof.id.clone();
    let mut row = div()
        .id(SharedString::from(format!("term-prof-{}", prof.id)))
        .flex_1()
        .min_w(px(0.))
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_primary))
        .cursor_pointer()
        .hover(move |s| s.bg(hover_bg))
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = open_tx.try_send(ShellEvent::Term(TermEvent::TermNew(id.clone())));
        })
        .child(
            div()
                .w(px(16.0))
                .flex()
                .justify_center()
                .text_color(rgba(p.text_muted))
                // `.itemIcon` кегля не задаёт → база codicon 16.
                // Глиф — ПО ПРОФИЛЮ (`s.icon` оригинала:
                // terminal-powershell / -cmd / -bash / -linux), а не
                // общий codicon-terminal на всех
                .child(crate::ui::icon::codicon_str(
                    crate::ui::codicon_map::codicon_by_name(prof.icon).unwrap_or("\u{ea85}"),
                    16.0,
                )),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .child(prof.label.clone()),
        );
    if is_default {
        // .defaultTag: fs-xs, text-muted, uppercase, ls .04em
        row = row.child(
            div()
                .text_size(px(m::FS_XS))
                .letter_spacing(px(m::FS_XS * 0.04))
                .text_color(rgba(p.text_muted))
                .child("DEFAULT"),
        );
    }
    row.focus_ring(
        &format!("term-prof-{}", prof.id),
        m::RADIUS_SM,
        rgba(p.accent_primary),
    )
    .into_any_element()
}

/// Звезда «шелл по умолчанию» справа от строки профиля.
fn default_star(
    prof: &crate::term::ShellProfile,
    is_default: bool,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> gpui::AnyElement {
    let star_tx = tx.clone();
    let id = prof.id.clone();
    div()
        .id(SharedString::from(format!("term-star-{}", prof.id)))
        .focus_ring(
            &format!("term-star-{}", prof.id),
            m::RADIUS_SM,
            rgba(p.accent_primary),
        )
        .flex_shrink_0()
        .w(px(24.0))
        .h(px(24.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        // .starOn: accent-primary (не yellow)
        .text_color(if is_default {
            rgba(p.accent_primary)
        } else {
            rgba(p.text_muted)
        })
        .hover({
            let hb = tint(rgba(p.text_primary), 0.10);
            move |s| {
                if is_default {
                    s.bg(hb)
                } else {
                    s.bg(hb).text_color(rgba(p.text_primary))
                }
            }
        })
        .tooltip(crate::ui::tooltip::tooltip(if is_default {
            "Default shell"
        } else {
            "Set as default"
        }))
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = star_tx.try_send(ShellEvent::Term(TermEvent::TermSetDefaultShell(id.clone())));
        })
        // codicon star-full / star (empty-вариант в шрифте общий)
        .child(crate::ui::icon::codicon(
            if is_default { "\u{eb59}" } else { "\u{ea6a}" },
            12.0,
        ))
        .into_any_element()
}
