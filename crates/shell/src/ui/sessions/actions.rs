//! Действия над сессиями: активация, создание, данные контекст-меню.

use kamin_model::Session;

pub(crate) fn new_no_folder_session() {
    crate::host_link::send_rpc("kamin:sessions:newNoFolderSession", vec![]);
}
/// SessionMenuData из сессии (для контекст-меню; используют сайдбар И табы).
pub fn menu_data(s: &Session) -> crate::ui::context_menu::SessionMenuData {
    crate::ui::context_menu::SessionMenuData {
        id: s.id.clone(),
        name: s.name.clone(),
        open: s.open,
        pinned: s.pinned,
        color: s.color.clone(),
    }
}
