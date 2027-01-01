//! Тело активного тула слота: сессии, дерево файлов, терминал, браузер,
//! проблемы, расширения, contributed-вью и заглушка для неизвестного тула.

use gpui::prelude::*;
use gpui::{AnyElement, Context, Window, div, px};
use kamin_theme::Palette;

use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::sessions_list::sessions_sidebar;

impl RootView {
    /// `onFocus={(e) => … e.currentTarget.select()}` адресной строки
    /// (`BrowserPane.tsx:96`): при получении фокуса адрес выделяется целиком,
    /// один раз на фокус.
    pub(crate) fn browser_select_all_on_focus(
        &mut self,
        focused: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if focused && !self.browser_addr_selected {
            self.browser_addr_selected = true;
            window.dispatch_action(Box::new(gpui_component::input::SelectAll), cx);
        } else if !focused && self.browser_addr_selected {
            self.browser_addr_selected = false;
        }
    }

    /// What was made of the colours of the theme is made anew.
    pub(crate) fn theme_changed(&mut self) {
        self.refresh_backdrop(crate::backdrop::Request::Change);
    }

    /// The picture for the current choice and brightness; it comes as an event.
    pub(crate) fn refresh_backdrop(&self, request: crate::backdrop::Request) {
        let dark = self.theme == kamin_theme::ThemeKind::Dark;
        crate::backdrop::ask(self.style.look.clone(), dark, request, &self.tx);
    }

    /// Показать тул слота, как клик по его плитке.
    pub(crate) fn show_tool(&mut self, slot: crate::activity::PanelSlot, id: &str) {
        // У сайдбара тело читает `sidebar_activity`, и выход из Customize
        // делает `ActivityClicked` — одного `set_active` мало (плитка
        // переставала переключать сайдбар).
        if slot == crate::activity::PanelSlot::Sidebar {
            let id = crate::activity::static_id(id);
            let _ = self.tx.try_send(ShellEvent::ActivityClicked(id));
        } else {
            self.want_slot(slot);
            // A rail stays on screen while its panel is hidden; choosing a
            // tool there shows the panel with it.
            let patch = crate::layout_visibility::activate_from_rail(
                &mut self.activity,
                &mut self.layout,
                slot,
                id,
            );
            self.persist_layout_patch(patch);
        }
        self.save_activity();
    }

    /// The list of sessions, in the sidebar or in another slot.
    pub(crate) fn sessions_body(
        &self,
        width: f32,
        window: &gpui::Window,
        p: &Palette,
    ) -> AnyElement {
        sessions_sidebar(
            self.visible_list(),
            &self.expanded_projects,
            self.renaming_session
                .as_deref()
                .zip(self.rename_input.as_ref()),
            crate::ui::sessions_list::ListView {
                message: self.list_message(),
                scroll: &self.sessions_scroll,
                width,
                height: window.viewport_size().height.into(),
            },
            &self.tx,
            p,
        )
    }

    /// The tool of a slot without tabs, under a head with its name. The tools
    /// that have buttons of their own draw the head themselves.
    pub(crate) fn headed_tool(
        &mut self,
        slot: crate::activity::PanelSlot,
        p: &'static Palette,
        window: &gpui::Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let id = self.activity.state(slot).active.clone()?;
        let body = self.tool_body(slot, p, window, cx)?;
        if matches!(id.as_str(), "tree" | "terminal" | "problems" | "extensions") {
            return Some(body);
        }
        let (name, _) = crate::activity::lookup_any(&id).unwrap_or_default();
        let (head, title) = (crate::ui::pane::head(p), crate::ui::pane::title(name, p));
        if let Some(page) = crate::activity::page_head(&id) {
            // Its page does not get what is pressed on the title.
            let title = title.occlude().into_any_element();
            let unused = Default::default();
            let panel = crate::ui::pane::over_page(page, head, title, unused, None, body);
            return Some(panel);
        }
        let head = head.child(title);
        let body = div().flex_1().min_h(px(0.)).child(body);
        let panel = div().flex().flex_col().size_full().min_h(px(0.));
        Some(panel.child(head).child(body).into_any_element())
    }

    pub(crate) fn tool_body(
        &mut self,
        slot: crate::activity::PanelSlot,
        p: &'static Palette,
        window: &gpui::Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let active = self.activity.state(slot).active.clone()?;
        // The tool has its panel for itself: its head is the head of the panel
        let alone = !slot.has_tabs();
        let el = match active.as_str() {
            #[cfg(debug_assertions)]
            crate::native_acceptance::LOADERS => crate::ui::debug_loaders::preview(p),
            id if crate::activity::dyn_tool(id).is_some() => {
                // Contributed контейнер: ВСЕ его вью стопкой, у каждого свой
                // хедер и тело — вебвью либо дерево провайдера
                // (`ContributedContainerBody.tsx:30-36`). Пустой контейнер —
                // плейсхолдер «No views».
                let tool = crate::activity::dyn_tool(id).unwrap();
                if tool.views.is_empty() {
                    return Some(crate::ui::panel_placeholder::activity_placeholder(
                        "circle-large",
                        "No views",
                        p,
                    ));
                }
                let mut stack = div().flex().flex_col().size_full().min_h(px(0.));
                let visible = self.loader_slot_visible(slot);
                let awaited = self.awaited_tools.remove(id);
                for v in tool.views {
                    if awaited && v.webview {
                        self.goes_on_waiting(&v.id);
                    }
                    // `.view { flex: 1; min-height: 0 }` — вью делят высоту
                    stack = stack.child(div().flex().flex_col().flex_1().min_h(px(0.)).child(
                        if v.webview {
                            self.contributed_webview_section(&v, p, visible, cx)
                        } else {
                            self.contributed_tree_section(&v, p)
                        },
                    ));
                }
                stack.into_any_element()
            }
            "tree" => self.file_tree_body(slot.as_str(), cx),
            "terminal" => return self.terminal_tool_body(alone, p, cx),
            "projects" => {
                self.sessions_body(self.sessions_scroll.bounds().size.width.into(), window, p)
            }
            "extensions" => crate::ui::extensions_panel::extensions_panel(
                Some(alone),
                self.cz.extensions.as_ref(),
                &self.cz.ext_icons,
                &self.cz.ext_status,
                &self.tx,
                p,
            ),
            "problems" => crate::ui::problems::problems_panel(
                alone,
                &self.diags,
                self.problems_filter,
                &self.problems_collapsed,
                self.problems_file_cap,
                &self.tx,
                p,
            ),
            other => {
                // Тул без нативного тела — ActivityPlaceholder оригинала
                // (ToolIcon 36 + «Nothing to show here yet.», без пикера)
                let Some(tool) = crate::activity::lookup(other) else {
                    // Its extension has not registered yet: the registry drops
                    // unknown tools as soon as it arrives.
                    self.schedule_loader_tick(cx);
                    self.awaited_tools.insert(other.to_string());
                    return Some(crate::ui::webview_skeleton::skeleton(
                        other,
                        crate::host_link::t0().elapsed(),
                        0,
                        p,
                    ));
                };
                crate::ui::panel_placeholder::activity_placeholder(tool.icon, tool.label, p)
            }
        };
        Some(el)
    }
}
