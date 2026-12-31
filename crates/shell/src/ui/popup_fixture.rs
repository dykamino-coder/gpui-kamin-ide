//! Настоящие меню оболочки для проверки общего правила размещения.
use super::*;
use crate::host_link::ShellEvent;
use gpui::{Context, Render, div, prelude::*, px};

pub(super) struct Fixture {
    pub kind: usize,
    pub tx: smol::channel::Sender<ShellEvent>,
}

impl Render for Fixture {
    fn render(&mut self, window: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
        let vw = f32::from(window.viewport_size().width);
        let vh = f32::from(window.viewport_size().height);
        let (x, y) = (vw - 20., vh / 2.);
        let p = kamin_theme::ThemeKind::Dark.on_glass();
        let tx = &self.tx;
        let content = match self.kind {
            0 | 12 => tool_picker::tool_picker(
                crate::activity::PanelSlot::Sidebar,
                true,
                (x, y, self.kind == 0),
                &crate::activity::ActivityModel::default(),
                tx,
            ),
            1 => layout_popover::layout_popover(&Default::default(), tx),
            2 => style::style_window(
                &style::View {
                    from_strip: false,
                    themes: &crate::theme::skins::all(),
                    recent: &crate::theme::catalog::Wardrobe::default().recent,
                    worn: "kamin.dark",
                    follows_system: true,
                    size: 100,
                    windows_size: 100,
                    automatic: true,
                    dark: true,
                    samples: &Default::default(),
                    packs: &crate::icon_theme::own_packs(),
                    icons: "",
                    pack_samples: &Default::default(),
                    look: &Default::default(),
                    picked: (0, crate::backdrop::Hsv([0.0; 3])),
                    own_photo: None,
                    all: false,
                    find: None,
                    query: "",
                },
                tx,
            ),
            3 => context_menu::session_menu(
                &context_menu::SessionMenu {
                    data: context_menu::SessionMenuData {
                        id: "test".into(),
                        name: "Test".into(),
                        open: true,
                        pinned: false,
                        color: None,
                    },
                    x,
                    y,
                },
                context_menu::Unpinned::default(),
                tx,
            ),
            4 => web_menu::web_menu(
                &web_menu::WebMenuState {
                    view: "test".into(),
                    x,
                    y,
                    items: (0..30)
                        .map(|i| Some((i, format!("Long menu item {i}"), true)))
                        .collect(),
                },
                tx,
            ),
            5 => file_menu::file_menu(
                &file_menu::FileMenu {
                    path: "test.rs".into(),
                    is_dir: true,
                    x,
                    y,
                    open_in: true,
                    is_root: false,
                    multi: vec![],
                },
                &[],
                tx,
            ),
            6 => file_panel_menu::file_panel_menu("files", x, y, tx),
            7 => editor::tab_menu::editor_tab_menu(
                &editor::tab_menu::EditorTabMenu {
                    index: 0,
                    path: "test.rs".into(),
                    x,
                    y,
                    pinned: false,
                },
                tx,
            ),
            8 => tabs::overflow::tabs_overflow_menu(&[], &Default::default(), x, y, tx),
            9 => div()
                .absolute()
                .left(px(vw - 30.))
                .top(px(vh - 30.))
                .w(px(30.))
                .h(px(30.))
                .child(overlay_cover::window_overlay(
                    term_shell_menu::shell_menu(None, tx),
                    60,
                ))
                .into_any_element(),
            10 => new_session_menu::new_session_menu(x, y, tx),
            11 => div()
                .absolute()
                .left(px(vw - 24.))
                .top(px(vh - 24.))
                .w(px(24.))
                .h(px(24.))
                .child(overlay_cover::window_overlay(
                    editor::tab_overflow_chrome::menu(
                        popover::menu::Menu::new("test-overflow"),
                        "test-missing-trigger",
                        (0..30).map(|i| {
                            let row = div().flex_shrink_0().h(px(32.));
                            row.child(format!("Tab {i}")).into_any_element()
                        }),
                    ),
                    60,
                ))
                .into_any_element(),
            _ => div()
                .absolute()
                .left(px(vw - 30.))
                .top(px(vh - 30.))
                .child(ds::dropdowns::sample_dropdown(true, "dark", tx, p))
                .into_any_element(),
        };
        div().relative().size_full().child(content)
    }
}
