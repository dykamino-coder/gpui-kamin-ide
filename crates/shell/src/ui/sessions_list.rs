//! Сайдбар sessions-mode (SessionsMode/ProjectGroup/SessionItem 1:1):
//!   [actions: New session (folder…) / No folder session — как меню «+»]
//!   [PROJECTS header]
//!   [группы проектов: chevron + folder-icon + name + count-badge, коллапс]
//!     [active-сессии всегда; inactive — под ними, только у раскрытой группы]
//!   Порядок групп: «No folder» первой, затем группы с активной сессией,
//!   затем по алфавиту.
//! Hover-поповеры (deferred pill): сессия=rename/disconnect/delete (+ pin инлайн),
//! группа=add/delete. RMB=полное контекст-меню. time/drag — след. итерация.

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
    // Ширина сайдбара прошлого кадра — бюджет усечения меток строк
    let sidebar_w = crate::probe::registry::bounds_of("sidebar")
        .map(|[_, _, w, _]| w)
        .unwrap_or(240.0);
    // .root: padding-top space-2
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
            .flex()
            .flex_col()
            .px(px(m::SPACE_2))
            .pb(px(m::SPACE_2))
            .pt(px(m::SPACE_1))
            // Порядок, подписи и иконки — как в меню «+» титлбара
            // (`overlay/layers/menus_session.rs`): сессия В ПАПКЕ (нативный
            // пикер) первой, без папки — второй
            .child(action_row(
                sidebar_w,
                "New session (folder…)",
                "\u{eaf7}",
                p,
                {
                    let tx = tx.clone();
                    move || {
                        let _ = tx.try_send(ShellEvent::NewSessionInFolderPrompt);
                    }
                },
            ))
            .child(action_row(
                sidebar_w,
                "No folder session",
                "\u{ebb5}",
                p,
                new_no_folder_session,
            )),
    );
    // PROJECTS header
    root = root.child(
        div()
            // `.header { flex-shrink: 0 }`
            .flex_shrink_0()
            .pl(px(m::SPACE_3))
            .pr(px(m::SPACE_2))
            .py(px(m::SPACE_2))
            .text_size(px(m::FS_XS))
            // `letter-spacing: 0.08em` (`SessionsMode.module.css:49`) —
            // трекинг даёт вендорный патч
            .letter_spacing(px(m::FS_XS * 0.08))
            .font(crate::ui::typo::ss01(gpui::FontWeight::MEDIUM))
            .text_color(rgba(p.text_muted))
            .child(view.message.unwrap_or("PROJECTS"))
            .whitespace_nowrap(),
    );

    let active = snap.active_session_id.clone().unwrap_or_default();
    crate::ui::sessions::status_dot::retain_known(snap.sessions.iter().map(|s| s.id.as_str()));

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
    let mut content = div().relative().flex_shrink_0().w_full().h(px(rows.height));
    for row in rows.needed(-f32::from(view.scroll.offset().y), view.height, &keep) {
        let element = match &row.item {
            Item::Header {
                name,
                project,
                total,
                collapsed,
            } => project_header(
                name,
                sidebar_w,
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
                sidebar_w,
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
    root.child(list.child(content))
        .when(view.message.is_some(), |el| {
            el.opacity(0.55).child(div().absolute().inset_0().occlude())
        })
        .into_any_element()
}
