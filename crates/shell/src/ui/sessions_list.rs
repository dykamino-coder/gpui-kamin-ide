//! The chats of the sidebar: two ways to start one, then the projects. A folded
//! project shows its open chats, an unfolded one the closed ones below them.

pub use crate::ui::sessions::actions::menu_data;
pub use crate::ui::sessions::pill::{anchor_for, overlay_pill};
pub use crate::ui::sessions::pill_menu::{
    project_actions_pill, project_actions_pill_width, session_actions_pill,
};
pub use crate::ui::sessions::rows::project_name;

use crate::ui::sessions::actions::new_no_folder_session;
use crate::ui::sessions::header::project_header;
use crate::ui::sessions::pill_menu::action_row;
use crate::ui::sessions::row::session_row;
use crate::ui::sessions::rows::{Item, Rows};

use std::collections::HashSet;

use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::input::InputState;
use kamin_metrics as m;
use kamin_model::SessionsSnapshot;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// Прокрутка списка и высота, которой хватает на его видимую область. Высота
/// окна подходит всегда; точный размер списка до раскладки кадра неизвестен.
#[derive(Clone, Copy)]
pub struct ListView<'a> {
    pub message: Option<&'static str>,
    pub scroll: &'a gpui::ScrollHandle,
    pub height: f32,
}

pub(crate) const LOADING: &str = "Loading sessions…";
pub(crate) const UNAVAILABLE: &str = "The session list file may be in use by another program or damaged. Your data is unchanged. The list will appear automatically when the file is available.";
pub fn sessions_sidebar(
    snap: Option<&SessionsSnapshot>,
    expanded: &HashSet<String>,
    renaming: Option<(&str, &Entity<InputState>)>,
    hover_pill: Option<&str>,
    view: ListView,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let mut root = div()
        .id("sidebar")
        .relative()
        .size_full()
        .flex()
        .flex_col()
        .pt(px(m::SPACE_2))
        .text_size(px(m::SIDEBAR_FONT_SIZE));

    let Some(snap) = snap else {
        let Some(message) = view.message else {
            return root.into_any_element();
        };
        return root
            .child(
                div()
                    .p(px(m::SPACE_3))
                    .text_color(rgba(p.text_muted))
                    .child(message),
            )
            .into_any_element();
    };
    // actions
    root = root.child(
        div()
            .relative()
            .flex()
            .flex_col()
            .gap(px(3.0))
            .px(px(m::SPACE_2))
            .child(crate::ui::sessions::pill_menu::ACTIONS.ground())
            // Порядок, подписи и иконки — как в меню «+» титлбара
            // (`overlay/layers/menus_session.rs`): сессия В ПАПКЕ (нативный
            // пикер) первой, без папки — второй
            .child(action_row("New session (folder…)", "square-pen", p, {
                let tx = tx.clone();
                move || {
                    let _ = tx.try_send(ShellEvent::NewSessionInFolderPrompt);
                }
            }))
            .child(action_row(
                "No folder session",
                "circle",
                p,
                new_no_folder_session,
            ))
            .child(crate::ui::sessions::pill_menu::ACTIONS.layer()),
    );
    root = root.child(
        div()
            .flex_shrink_0()
            .h(px(1.0))
            .mx(px(20.0))
            .my(px(10.0))
            .bg(rgba(p.line)),
    );
    // The heading of the projects
    root = root.child(
        div()
            // `.header { flex-shrink: 0 }`
            .flex_shrink_0()
            .h(px(26.0))
            .flex()
            .items_center()
            .px(px(20.0))
            .text_size(px(11.0))
            // `letter-spacing: 0.08em` (`SessionsMode.module.css:49`) —
            // трекинг даёт вендорный патч
            .letter_spacing(px(11.0 * 0.075))
            .font(crate::ui::typo::ss01(gpui::FontWeight::MEDIUM))
            .text_color(rgba(p.text_muted))
            .child(view.message.unwrap_or("Projects"))
            .whitespace_nowrap(),
    );

    let active = snap.active_session_id.clone().unwrap_or_default();
    crate::ui::sessions::status_dot::retain_working(&snap.sessions);

    crate::ui::focus_ring::reveal_in(view.scroll, "srow:");
    let rows = Rows::new(snap, expanded);
    let focused = crate::ui::focus_ring::focused_id();
    let keep: Vec<&str> = renaming
        .map(|(id, _)| id)
        .into_iter()
        .chain(focused.as_deref().and_then(|id| id.strip_prefix("srow:")))
        .collect();
    let mut list = crate::ui::sessions::layout::scroll_list(view.scroll);
    if rows.placed.is_empty() {
        list = list.child(
            div()
                .px(px(12.0))
                .py(px(m::SPACE_3))
                .text_color(rgba(p.text_muted))
                .child("No projects yet. Open a folder or start a session."),
        );
    }
    let mut content = div()
        .relative()
        .flex_shrink_0()
        .w_full()
        .h(px(rows.height))
        .child(crate::ui::sessions::row::CHATS.ground());
    for row in rows.needed(-f32::from(view.scroll.offset().y), view.height, &keep) {
        let element = match &row.item {
            Item::Header {
                name,
                project,
                total,
                collapsed,
            } => project_header(
                name,
                *total,
                *collapsed,
                project.id.clone(),
                project.folder_path.as_deref(),
                hover_pill.and_then(|id| id.strip_prefix("grp:")) == Some(project.id.as_str()),
                tx,
                p,
            ),
            Item::NoSessions => div()
                .pl(px(18.0))
                .py(px(2.0))
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_muted))
                .child("No sessions yet.")
                .into_any_element(),
            Item::Session(s) => session_row(
                s,
                s.id == active,
                renaming
                    .filter(|(id, _)| *id == s.id)
                    .map(|(_, input)| input),
                hover_pill == Some(s.id.as_str()),
                tx,
                p,
            ),
        };
        content = content.child(
            div()
                .absolute()
                .top(px(row.top))
                .left_0()
                .right_0()
                .h(px(row.height))
                .child(element),
        );
    }
    let content = content.child(crate::ui::sessions::row::CHATS.layer());
    root.child(list.child(content))
        .when(view.message.is_some(), |el| {
            el.opacity(0.55).child(div().absolute().inset_0().occlude())
        })
        .into_any_element()
}
