//! Расширения и самообновление: список и статусы расширений,
//! удаление, проверка и установка новой версии IDE.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::CzEvent;
use crate::host_link::{self, ShellEvent};
use crate::state::fs_ops::request_extensions_blocking;
use gpui::Context;

use crate::root::{RootView, system_theme};

impl RootView {
    /// Расширения и самообновление: список и статусы расширений.
    pub(crate) fn apply_extensions_updates(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::Cz(CzEvent::ExtensionsLoaded(list)) => {
                // Иконки тянем по одной на id, как `iconCache` оригинала
                // (`ExtensionsPanel.tsx:14-26`): повторно не запрашиваем
                for e in &list {
                    if !self.cz.ext_icons.contains_key(&e.id) {
                        // Заглушка «запрошено», чтобы не слать дубли
                        self.cz.ext_icons.insert(e.id.clone(), None);
                        host_link::request_extension_icon(self.tx.clone(), e.id.clone());
                    }
                }
                self.cz.extensions = Some(list);
            }
            ShellEvent::Cz(CzEvent::ExtensionsStatus(s)) => self.cz.ext_status = s,
            ShellEvent::Cz(CzEvent::UninstallExtension(id)) => {
                // Оптимистично убрать строку + RPC + перезагрузка списка
                if let Some(exts) = self.cz.extensions.as_mut() {
                    exts.retain(|e| e.id != id);
                }
                let tx = self.tx.clone();
                std::thread::spawn(move || {
                    crate::host::rpc::request_shown(
                        "kamin:extensions:uninstall",
                        vec![serde_json::json!(id)],
                        &tx,
                        &format!("Could not uninstall {id}"),
                    );
                    request_extensions_blocking(&tx);
                });
            }
            ShellEvent::Commands(cmds) => self.commands = cmds,
            ShellEvent::Cz(CzEvent::StatusCounts(counts)) => self.status_counts = counts,
            ShellEvent::Cz(CzEvent::StartUpdateInstall) => {
                // Инсталлер закроет это окно сам: правки спасаем до запуска.
                if let Some(path) = self.unsaved_files().first() {
                    let name = crate::file_names::basename_of(path);
                    let _ = self
                        .tx
                        .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                            id: "update-unsaved".into(),
                            severity: "warning".into(),
                            title: None,
                            message: format!("Save “{name}” first, then update KaminIDE."),
                            actions: Vec::new(),
                            duration_ms: None,
                            sticky: false,
                        }));
                } else if self.update_progress.is_none()
                    && let Some(info) = self.update_available.clone()
                {
                    self.update_progress = Some((0, None));
                    crate::updater::install(info, self.tx.clone());
                }
            }
            ShellEvent::Cz(CzEvent::UpdateProgress(done, total)) => {
                self.update_progress = Some((done, total));
            }
            ShellEvent::Cz(CzEvent::GracefulQuit { handoff }) => {
                if handoff && self.ed.owners.launching && self.unsaved_files().is_empty() {
                    self.finish_quit(cx)
                } else {
                    self.request_quit(handoff, cx)
                }
            }
            ShellEvent::Cz(CzEvent::UpdateReady(path)) => {
                if self.unsaved_files().is_empty()
                    && self.saving_for_quit.is_none()
                    && !self.pending_quit
                {
                    self.ed.owners.installer = Some(path);
                    self.save_and_quit(true, cx);
                } else {
                    let _ = self
                        .tx
                        .try_send(ShellEvent::Cz(CzEvent::UpdateInstallFailed(
                            "Update paused. Save or discard your changes and try again.".into(),
                        )));
                }
            }
            ShellEvent::Cz(CzEvent::UpdateInstallFailed(err)) => {
                self.ed.owners.launching = false;
                self.update_progress = None;
                let _ = self
                    .tx
                    .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                        id: "update-failed".into(),
                        severity: "error".into(),
                        title: None,
                        message: format!("Update failed: {err}"),
                        actions: vec!["Dismiss".into()],
                        duration_ms: None,
                        sticky: true,
                    }));
            }
            ShellEvent::SetThemeChoice(choice) => {
                // Builtin Dark/Light/System сбрасывают contributed-тему
                // (включая её бут-кэш — иначе следующий старт поднял бы её)
                kamin_theme::set_contributed(None);
                crate::ui::webview_theme::set_contrib_colors(None);
                crate::theme_sync::set_contrib_syntax(None);
                let _ = std::fs::remove_file(crate::theme_sync::theme_cache_path());
                self.contrib_theme_id = None;
                self.contrib_theme_asked = None;
                self.theme_choice = choice;
                self.theme = match choice {
                    "light" => kamin_theme::ThemeKind::Light,
                    "system" => system_theme(cx),
                    _ => kamin_theme::ThemeKind::Dark,
                };
                crate::theme_sync::apply(self.theme, cx);
                self.rebake_welcome_glow();
                // Живым вебвью тему доносит postMessage — без перезагрузки
                crate::ui::webview_theme::push_live();
                crate::layout_store::save_patch(serde_json::json!({
                    "themeChoice": choice,
                    "contributedThemeId": serde_json::Value::Null,
                }));
            }
            ShellEvent::Cz(CzEvent::SetContributedTheme(id, path, dark_ui)) => {
                self.request_contributed_theme(id, path, dark_ui);
            }
            ShellEvent::Cz(CzEvent::ThemeRead(id, dark_ui, theme)) => {
                self.apply_read_theme(id, dark_ui, theme, cx);
            }
            ShellEvent::RunCommand(id) => {
                self.palette_open = false;
                self.palette_input = None;
                self.palette_sub = None;
                crate::host::rpc::fire("kamin:command:execute", vec![serde_json::json!(id)]);
            }
            ShellEvent::Cz(CzEvent::CheckForUpdates) => {
                // Host request and HTTP run on a worker (update_check.rs);
                // the status bar shows "Checking for updates…" meanwhile.
                crate::update_check::start(self.tx.clone());
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
