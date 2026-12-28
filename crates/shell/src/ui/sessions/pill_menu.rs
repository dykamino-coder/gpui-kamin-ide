//! Меню-пилюли действий: сессия, проект, оверлейная отрисовка.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use crate::ui::sessions::pill::{pill_btn, pill_wrap};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;
use serde_json::json;
use smol::channel::Sender;

/// Hover-пилюля действий сессии: rename / disconnect (open) / delete.
pub fn session_actions_pill(
    s: &Session,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let mut pill = pill_wrap(format!("pill-s-{}", s.id), p).child(pill_btn(
        format!("rn-{}", s.id),
        "pencil",
        "Rename",
        rgba(p.glass.ink),
        p,
        {
            let tx = tx.clone();
            let id = s.id.clone();
            move || {
                let _ = tx.try_send(ShellEvent::BeginRename(id.clone()));
            }
        },
    ));
    if s.open {
        pill = pill.child(pill_btn(
            format!("dc-{}", s.id),
            "unplug",
            "Disconnect (free from memory)",
            rgba(p.glass.ink),
            p,
            {
                let id = s.id.clone();
                let tx = tx.clone();
                move || {
                    let _ = tx.try_send(ShellEvent::LocalSessionClosed(id.clone()));
                    let id = id.clone();
                    let _ = tx.try_send(ShellEvent::HostRpc(
                        "kamin:sessions:deactivate",
                        vec![json!(id)],
                        None,
                    ));
                }
            },
        ));
    }
    pill.child(pill_btn(
        format!("del-{}", s.id),
        "trash-2",
        "Delete session",
        rgba(p.accent_red),
        p,
        {
            let tx = tx.clone();
            let id = s.id.clone();
            let name = s.name.clone();
            move || {
                let _ = tx.try_send(ShellEvent::OpenModal(crate::ui::modal::Modal {
                    title: "Delete session?".into(),
                    body: format!(
                        "Session <strong>{name}</strong> will be removed. This cannot be undone."
                    )
                    .into(),
                    confirm_label: "Delete".into(),
                    danger: true,
                    ..crate::ui::modal::Modal::of(crate::ui::modal::ModalAction::DeleteSession(
                        id.clone(),
                    ))
                }));
            }
        },
    ))
    .into_any_element()
}
/// The two ways to start a chat share a highlight.
pub(crate) const ACTIONS: Strip = Strip::new("chat-actions", Axis::Down, m::SIDEBAR_ROW_RADIUS);

/// Полноширинная action-строка (New session (folder…) / No folder session).
/// Иконки и подписи — те же, что в меню «+» титлбара (решение владельца,
/// 2026-10-13): codicon folder-opened и circle-large-outline.
pub(crate) fn action_row(
    label: &'static str,
    icon: &'static str,
    p: &Palette,
    on_click: impl Fn() + 'static,
) -> AnyElement {
    // `data-tooltip` кнопок (`SessionsMode.tsx:14,17`) — их не было
    let tip = if label == "No folder session" {
        "Start without a folder"
    } else {
        "Pick a folder, then start a session"
    };
    let hover_bg = rgba(p.raise);
    let hf = rgba(p.text_primary);
    let group: SharedString = format!("act-{label}").into();
    let row = div().id(label).group(group.clone());
    ACTIONS
        .cell(row, label, Ground::Hover(hover_bg))
        .flex()
        .items_center()
        .gap(px(10.0))
        .w_full()
        .h(px(m::SIDEBAR_ACTION_HEIGHT))
        .pl(px(m::SPACE_3))
        .pr(px(m::SIDEBAR_ROW_PAD_X))
        .rounded(px(m::SIDEBAR_ROW_RADIUS))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .text_size(px(m::SIDEBAR_FONT_SIZE))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .whitespace_nowrap()
        .hover(move |s| s.text_color(hf))
        .on_mouse_down(gpui::MouseButton::Left, move |_, _, _| on_click())
        .child(
            crate::ui::icon::ui_icon(icon, 16.0)
                .text_color(rgba(p.text_muted))
                .group_hover(group, move |s| s.text_color(hf)),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .child(div().w_full().truncate().child(label)),
        )
        .into_any_element()
}
/// Ширина пилюли проекта для клампа: кнопки по 24, gap 2, p 3×2, border 1×2.
pub fn project_actions_pill_width(has_folder: bool) -> f32 {
    let n = if has_folder { 3.0 } else { 2.0 };
    n * 24.0 + (n - 1.0) * 2.0 + 8.0
}
/// Hover-пилюля действий группы проекта: add-session + reveal-folder (если
/// у проекта есть папка) + delete-project.
pub fn project_actions_pill(
    pid: &str,
    name: &str,
    folder_path: Option<&str>,
    count: usize,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let mut pill = pill_wrap(format!("pill-p-{pid}"), p).child(pill_btn(
        format!("padd-{pid}"),
        "plus",
        "New session here",
        rgba(p.glass.ink),
        p,
        {
            let pid = pid.to_string();
            move || {
                let pid = pid.clone();
                crate::host_link::send_rpc("kamin:sessions:newSession", vec![json!(pid)]);
            }
        },
    ));
    if let Some(folder) = folder_path.filter(|f| !f.is_empty()) {
        // Открыть папку проекта в Проводнике (решение владельца, 2026-10-13)
        let (tx, folder) = (tx.clone(), folder.to_string());
        pill = pill.child(pill_btn(
            format!("pdir-{pid}"),
            "folder-open",
            "Reveal in File Explorer",
            rgba(p.glass.ink),
            p,
            move || crate::os_open::reveal_from(folder.clone(), &tx),
        ));
    }
    pill.child(pill_btn(
        format!("pdel-{pid}"),
        "trash-2",
        "Delete project + its sessions",
        rgba(p.accent_red),
        p,
        {
            let tx = tx.clone();
            let pid = pid.to_string();
            let name = name.to_string();
            move || {
                let _ = tx.try_send(ShellEvent::OpenModal(super::questions::delete_project(
                    pid.clone(),
                    &name,
                    count,
                )));
            }
        },
    ))
    .into_any_element()
}
