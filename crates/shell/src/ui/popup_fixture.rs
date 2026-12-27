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
        let p = kamin_theme::ThemeKind::Dark.palette();
        let tx = &self.tx;
        let content = match self.kind {
            0 | 12 => tool_picker::tool_picker(
                crate::activity::PanelSlot::Sidebar,
                true,
                x,
                y,
                self.kind == 0,
                &crate::activity::ActivityModel::default(),
                tx,
                vw,
                vh,
                window,
                p,
            ),
            1 => layout_popover::layout_popover(&Default::default(), vw, vh, tx, p),
            2 => appearance_popover::appearance_popover(
                kamin_theme::ThemeKind::Dark,
                "system",
                &[],
                None,
                &[],
                None,
                vw,
                vh,
                window,
                tx,
                p,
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
                tx,
                vw,
                vh,
                p,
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
                vw,
                vh,
                p,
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
                vw,
                vh,
                p,
            ),
            6 => file_panel_menu::file_panel_menu("files", x, y, tx, vw, vh, p),
            7 => editor::tab_menu::editor_tab_menu(
                &editor::tab_menu::EditorTabMenu {
                    index: 0,
                    path: "test.rs".into(),
                    x,
                    y,
                    pinned: false,
                },
                tx,
                vw,
                vh,
                p,
            ),
            8 => tabs::overflow::tabs_overflow_menu(&[], x, y, vw, vh, tx, p),
            9 => div()
                .absolute()
                .left(px(vw - 30.))
                .top(px(vh - 30.))
                .w(px(30.))
                .h(px(30.))
                .child(overlay_cover::window_overlay(
                    term_shell_menu::shell_menu(None, None, false, vw, vh, p, tx),
                    60,
                ))
                .into_any_element(),
            10 => new_session_menu::new_session_menu(x, y, vw, vh, tx, p),
            11 => div()
                .absolute()
                .left(px(vw - 24.))
                .top(px(vh - 24.))
                .w(px(24.))
                .h(px(24.))
                .child(overlay_cover::window_overlay(
                    editor::tab_overflow_chrome::menu(
                        "test-overflow".into(),
                        "test-missing-trigger",
                        [vw, vh],
                        p,
                    )
                    .children(
                        (0..30).map(|i| div().flex_shrink_0().h(px(32.)).child(format!("Tab {i}"))),
                    ),
                    60,
                ))
                .into_any_element(),
            _ => div()
                .absolute()
                .left(px(vw - 30.))
                .top(px(vh - 30.))
                .child(ds::dropdowns::sample_dropdown(
                    true,
                    "dark",
                    false,
                    tx,
                    p,
                    [vw, vh],
                ))
                .into_any_element(),
        };
        div().relative().size_full().child(content)
    }
}
