//! Контекст-меню сессии, файла, таба и поповеры оформления.

use crate::host_link::ShellEvent;
use crate::overlay::tool_menu::tool_tab_menu;
use crate::root::RootView;

use crate::ui::overlay_cover::OverlayLayer;

pub(crate) fn add_menus_context(
    mut layer: OverlayLayer,
    r: &RootView,
    tx: &smol::channel::Sender<ShellEvent>,
) -> OverlayLayer {
    if let Some(menu) = r.web_menu.as_ref()
        && !crate::host::webview_page::is_modal(&menu.view)
    {
        layer = layer.child(crate::ui::web_menu::web_menu(menu, tx));
    }

    if let Some(menu) = r.session_menu.clone() {
        // Скрим-закрытие делает main, ховеры соседних элементов живут.
        let sessions = r.sessions.as_ref().map(|snap| &snap.sessions[..]);
        let closes = crate::ui::context_menu::Unpinned::of(sessions.unwrap_or_default());
        layer = layer.child(crate::ui::context_menu::session_menu(&menu, closes, tx));
    }

    if let Some(menu) = r.file_menu.clone() {
        layer = layer.child(crate::ui::file_menu::file_menu(&menu, &r.explorer_menu, tx));
    }

    if let Some(menu) = r.ed.editor_tab_menu.as_ref() {
        layer = layer.child(crate::ui::editor_tabs::editor_tab_menu(menu, tx));
    }

    if r.layout_popover {
        layer = layer.child(crate::ui::layout_popover::layout_popover(
            &r.layout_on_screen(),
            tx,
        ));
    }
    if r.style_window {
        let style = &r.style;
        let view = crate::ui::style::View {
            from_strip: r.zen_shown(),
            themes: &style.themes,
            recent: &style.wardrobe.recent,
            worn: style.worn(),
            follows_system: style.choice == "system",
            size: style.size.value(),
            windows_size: style.size.system(),
            automatic: style.size.automatic(),
            dark: r.theme == kamin_theme::ThemeKind::Dark,
            samples: &style.samples,
            packs: &style.packs,
            icons: &style.icons,
            pack_samples: &style.pack_samples,
            look: &style.look,
            picked: style.picked,
            own_photo: style.own_photo.as_ref(),
            all: style.all,
            find: style.find.as_ref(),
            query: &style.query,
        };
        layer = layer.child(crate::ui::style::style_window(&view, tx));
    }

    if let Some((slot, id, x, y)) = r.tool_tab_menu.clone() {
        layer = layer.child(tool_tab_menu(slot, id, (x, y), r.tool_menu_sub, tx));
    }
    layer
}
