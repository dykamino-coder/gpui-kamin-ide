//! Публикация активных оверлей-состояний для probe-команды `overlay`.

use crate::root::RootView;

/// Собирает список активных оверлеев кадра и отдаёт его в probe-реестр.
pub(crate) fn publish_states(r: &RootView) {
    let mut st = open_overlays(r);
    if !r.toasts.is_empty() {
        st.push("toasts");
    }
    if r.hover_pill.is_some() {
        st.push("hover_pill");
    }
    crate::probe::registry::set_overlay_states(st);
}

/// Открытые меню, поиски и диалоги: Escape и Enter — им.
pub(crate) fn open_overlays(r: &RootView) -> Vec<&'static str> {
    let mut st: Vec<&'static str> = Vec::new();
    if r.term.term_menu_open {
        st.push("term_menu");
    }
    if r.ed.file_tabs_overflow_open {
        st.push("file_tabs_overflow");
    }
    if r.session_menu.is_some() {
        st.push("session_menu");
    }
    if r.file_menu.is_some() {
        st.push("file_menu");
    }
    if r.ed.editor_tab_menu.is_some() {
        st.push("editor_tab_menu");
    }
    if r.layout_popover {
        st.push("layout_popover");
    }
    if r.appearance_popover {
        st.push("appearance_popover");
    }
    if r.tool_tab_menu.is_some() {
        st.push("tool_tab_menu");
    }
    if r.quick_pick.is_some() {
        st.push("quick_pick");
    }
    if r.tool_picker.is_some() {
        st.push("tool_picker");
    }
    if r.file_panel_menu.is_some() {
        st.push("file_panel_menu");
    }
    if r.modal.is_some() {
        st.push("modal");
    }
    if r.tabs_overflow_open.is_some() {
        st.push("tabs_overflow");
    }
    if r.new_session_menu.is_some() {
        st.push("new_session_menu");
    }
    if r.palette_open {
        st.push("palette");
    }
    if r.sov.quickopen_open {
        st.push("quickopen");
    }
    if r.sov.fif_open {
        st.push("fif");
    }
    if r.sov.ws_open {
        st.push("ws");
    }
    st
}
