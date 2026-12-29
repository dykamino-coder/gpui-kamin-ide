//! Customize: страницы настроек — темы, иконочные темы, горячие клавиши,
//! элементы статус-бара и страницы от расширений.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::CzEvent;
use crate::events::TreeEvent;
use crate::host_link::{self, ShellEvent};

use crate::root::RootView;

impl RootView {
    /// Customize: страницы настроек — темы, иконочные темы, горячие клавиши.
    pub(crate) fn apply_customize_pages(&mut self, event: ShellEvent) {
        match event {
            ShellEvent::Cz(CzEvent::ExtensionIcon(id, url)) => {
                self.cz.ext_icons.insert(id, url);
            }
            ShellEvent::Cz(CzEvent::StatusBarSnapshot(items)) => {
                self.status_items.clear();
                if let Some(arr) = items.as_array() {
                    for v in arr {
                        if let Some(it) = crate::ui::status_bar::ContribItem::from_value(v) {
                            self.status_items.insert(it.id.clone(), it);
                        }
                    }
                }
            }
            ShellEvent::Cz(CzEvent::StatusBarUpsert(v)) => {
                if let Some(it) = crate::ui::status_bar::ContribItem::from_value(&v) {
                    if it.visible {
                        self.status_items.insert(it.id.clone(), it);
                    } else {
                        self.status_items.remove(&it.id);
                    }
                }
            }
            ShellEvent::Cz(CzEvent::StatusBarRemove(id)) => {
                self.status_items.remove(&id);
            }
            ShellEvent::Cz(CzEvent::UpdateAvailable(info)) => {
                self.update_available = Some(info);
            }
            ShellEvent::Cz(CzEvent::KeybindingsList(items)) => {
                self.contrib_keys = crate::contrib_keys::Bindings::new(&items);
            }
            ShellEvent::Cz(CzEvent::CustomizePages(pages)) => {
                // Contributed-страницы обязаны попасть в реестр известных
                // вью: и HTML (`kamin:webviewView:html`), и сообщения
                // (`kamin:webview:post`) фильтруются по `webview_known`, а
                // `KNOWN_WEBVIEWS` знает только chat/plan/console. Без этой
                // регистрации страница получала resolve, но её HTML молча
                // выбрасывался — «Loading…» навсегда.
                for page in pages.iter().flat_map(|c| &c.views) {
                    host_link::register_dynamic_webview(&page.id);
                    // Ресолв — ТОЛЬКО по открытию страницы. Ранний ресолв всех
                    // десяти давал шторм: каждая отдаёт ~1.6 МБ HTML и свои
                    // стартовые invoke, то есть ~16 МБ и под сотню запросов
                    // разом — данные активной страницы приходили через 40 с.
                }
                self.cz.customize_pages = pages;
            }
            ShellEvent::Tree(TreeEvent::RevealView(container, view, keyboard_focus)) => {
                self.pending_keyboard_view = view.clone().filter(|_| keyboard_focus);
                // `ipc.ts:290-317`: у customize-контейнера reveal = открыть
                // Customize на КОНКРЕТНОЙ странице (`p.view ?? container`),
                // у остальных — пин/активация слота
                let is_cz = self.cz.customize_pages.iter().any(|c| c.id == container);
                if is_cz {
                    let page = view.unwrap_or_else(|| container.clone());
                    let _ = self
                        .tx
                        .try_send(ShellEvent::Cz(CzEvent::SetCustomizeContribPage(page)));
                } else {
                    let tool = crate::activity::dyn_tool(&container);
                    let opened = crate::state::reveal_slot::reveal(
                        &mut self.activity,
                        &mut self.layout,
                        &container,
                        tool.as_ref().map(|tool| tool.location.as_str()),
                    );
                    if let Some(slot) = crate::activity::PanelSlot::ALL
                        .into_iter()
                        .find(|slot| self.activity.is_pinned(*slot, &container))
                    {
                        self.want_slot(slot);
                    }
                    self.save_activity();
                    if opened {
                        self.persist_active_session_layout();
                    }
                }
            }
            ShellEvent::Cz(CzEvent::SetCustomizeContribPage(id)) => {
                // Выбор страницы Customize подразумевает сам режим Customize:
                // иначе страница «выбрана», но экран показывает рабочую область
                self.cz.customize_open = true;
                self.cz.customize_panel = "contrib";
                // Другая страница — прежняя навигация больше не актуальна
                if self.cz.customize_contrib.as_deref() != Some(id.as_str()) {
                    self.cz.cz_nav_done = None;
                }
                // Cached HTML can be visible before its live provider attaches.
                host_link::resolve_webview(id.clone());
                self.cz.customize_contrib = Some(id);
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
