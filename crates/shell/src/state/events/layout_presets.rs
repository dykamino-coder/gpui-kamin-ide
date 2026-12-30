//! Раскладка: пресеты (сохранение, применение, экспорт и импорт)
//! и пользовательские настройки приложения.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::CzEvent;
use crate::events::EdEvent;
use crate::host_link::{self, ShellEvent};
use crate::state::fs_ops::{request_extensions, request_extensions_blocking};

use crate::root::RootView;

impl RootView {
    /// Раскладка: пресеты (сохранение, применение, экспорт и импорт).
    pub(crate) fn apply_layout_presets(&mut self, event: ShellEvent) {
        match event {
            ShellEvent::Cz(CzEvent::ToggleCustomize) => {
                if self.cz.legacy_bridge.is_none() {
                    let tx = self.tx.clone();
                    std::thread::spawn(move || {
                        let found = crate::legacy_bridge::detect_electron_bridge();
                        let _ = tx.try_send(ShellEvent::Cz(CzEvent::LegacyBridge(found)));
                    });
                }
                self.cz.customize_open = !self.cz.customize_open;
                // Оригинал размонтирует CustomizeMode при выходе, а раскрытие
                // группы живёт в его `useState(true)` — при входе оно снова
                // раскрыто.
                if self.cz.customize_open {
                    self.cz.customize_contrib_collapsed.clear();
                }
                // Открытие Customize — точный момент, когда список contributed
                // страниц обязан быть свежим: снапшот реестра, снятый на
                // холодном старте, пуст, а `registry:update` может не прийти
                // вовсе (расширение уже active, а группы в наве нет).
                if self.cz.customize_open && self.cz.customize_pages.is_empty() {
                    host_link::request_status(self.tx.clone());
                }
                if self.cz.customize_open && self.cz.app_prefs.is_none() {
                    // Добор: обычно префы уже пришли по `WsConnected`, но
                    // панель могли открыть раньше ответа или после обрыва WS.
                    host_link::request_app_prefs(self.tx.clone());
                }
            }
            ShellEvent::Cz(CzEvent::LegacyBridge(found)) => {
                self.cz.legacy_removing = false;
                self.cz.legacy_bridge = Some(found);
            }
            ShellEvent::Cz(CzEvent::SetCustomizePanel(id)) => {
                self.cz.customize_panel = id;
                if id == "extensions" && self.cz.extensions.is_none() {
                    request_extensions(self.tx.clone());
                }
            }
            ShellEvent::Cz(CzEvent::ToggleExtension(id, enabled)) => {
                // Оптимистично + RPC + перезагрузка списка (статусы обновятся)
                if let Some(exts) = self.cz.extensions.as_mut()
                    && let Some(e) = exts.iter_mut().find(|e| e.id == id)
                {
                    e.enabled = enabled;
                }
                let tx = self.tx.clone();
                std::thread::spawn(move || {
                    let failed = if enabled {
                        "The extension was not turned on"
                    } else {
                        "The extension was not turned off"
                    };
                    crate::host::rpc::request_shown(
                        "kamin:extensions:setEnabled",
                        vec![serde_json::json!(id), serde_json::json!(enabled)],
                        &tx,
                        failed,
                    );
                    request_extensions_blocking(&tx);
                });
            }
            ShellEvent::Cz(CzEvent::ToggleProblemsFilter(sev)) => {
                self.problems_filter = if self.problems_filter == Some(sev) {
                    None
                } else {
                    Some(sev)
                };
            }
            ShellEvent::Cz(CzEvent::PrefsLoaded(toasts, skip_delete_confirm)) => {
                self.cz.app_prefs = Some((toasts, skip_delete_confirm));
            }
            ShellEvent::Cz(CzEvent::SetPref(key, value)) => {
                if key == "skipTerminalPasteWarning" {
                    self.term.skip_paste_warning = value;
                    crate::layout_store::save_patch(
                        serde_json::json!({"skipTerminalPasteWarning":value}),
                    );
                    return;
                }
                // Оптимистично + RPC в фоне
                if let Some((toasts, skip_delete_confirm)) = self.cz.app_prefs.as_mut() {
                    match key {
                        "backgroundToasts" => *toasts = value,
                        "skipDeleteConfirm" => *skip_delete_confirm = value,
                        _ => {}
                    }
                }
                crate::host::rpc::fire("kamin:prefs:set", vec![serde_json::json!({ key: value })]);
            }
            ShellEvent::Ed(EdEvent::TabDragOver(i)) => {
                if let Some(td) = self.ed.tab_drag.as_mut()
                    && td.started
                {
                    td.over = Some(i);
                }
            }
            ShellEvent::ToggleLayoutFlag(key) => {
                let Some((flag, _)) = crate::layout_visibility::flag_mut(&mut self.layout, key)
                else {
                    return;
                };
                let value = !*flag;
                // Same owner as rail clicks and the Tools picker; the active
                // session's snapshot follows every layout change.
                self.apply_layout_flags(&[key], value);
            }
            ShellEvent::ToggleSlotPanel(slot) => {
                self.toggle_slot_panel(slot);
            }
            ShellEvent::ToggleFileCard => {
                let patch = crate::slot_toggle::toggle_file_card(&mut self.layout);
                self.persist_layout_patch(patch);
            }
            ShellEvent::ApplyLayoutPreset(name) => {
                let presets = crate::layout_store::load_presets();
                if let Some(pr) = presets.iter().find(|p| p.name == name) {
                    // Патч, НЕ полная замена файла: replace_layout стирал
                    // все вне-схемные ключи (открытые файлы, тему, раскладку
                    // тулов, порядок чипов) одним кликом (аудит персиста, P0).
                    let mut patch = pr.snapshot.clone();
                    // A preset saved before a top card had its own flag
                    // shows that card, in the file as on screen.
                    if let Some(obj) = patch.as_object_mut() {
                        obj.entry("rightPanelTopVisible").or_insert(true.into());
                        obj.entry("filePanelTopVisible").or_insert(true.into());
                    }
                    if let Ok(snap) =
                        serde_json::from_value::<kamin_model::LayoutSnapshot>(patch.clone())
                    {
                        self.layout = snap.chosen();
                        if let Some(obj) = patch.as_object_mut() {
                            obj.insert("look".into(), self.layout.look.into());
                        }
                    }
                    crate::layout_store::save_patch(patch);
                }
            }
            ShellEvent::DeleteLayoutPreset(name) => {
                let mut presets = crate::layout_store::load_presets();
                presets.retain(|p| p.name != name);
                crate::layout_store::save_presets(&presets);
            }
            ShellEvent::SetDefaultLayoutPreset(name) => {
                let mut presets = crate::layout_store::load_presets();
                for p in presets.iter_mut() {
                    p.default = p.name == name && !p.default;
                }
                crate::layout_store::save_presets(&presets);
            }
            ShellEvent::ToolDragOverTab(slot, idx) => {
                // Ховер ЧУЖОГО таба при зажатой ЛКМ = драг (порог заведомо
                // пройден при смене таба; тот же приём, что у чипов)
                let own_idx = self
                    .tool_drag
                    .as_ref()
                    .and_then(|td| self.tab_index_of(slot, &td.id));
                if let Some(td) = self.tool_drag.as_mut()
                    && (td.started || slot != td.src || Some(idx) != own_idx)
                {
                    td.started = true;
                    td.over = Some(slot);
                    td.over_index = Some(idx);
                }
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
