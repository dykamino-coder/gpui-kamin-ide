//! Тема из расширения: чтение через хост и применение ответа.

use crate::events::CzEvent;
use crate::host_link::{self, ShellEvent};
use crate::state::model::RootView;
use gpui::Context;
use serde_json::{Value, json};

impl RootView {
    pub(crate) fn request_contributed_theme(&mut self, id: String, path: String, dark_ui: bool) {
        self.contrib_theme_asked = Some(id.clone());
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let theme = host_link::client()
                .ok_or_else(|| "host is not connected".to_string())
                .and_then(|client| client.request("kamin:theme:read", vec![json!(path)]))
                .map_err(|error| format!("{path}: {error}"));
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ThemeRead(id, dark_ui, theme)));
        });
    }

    pub(crate) fn apply_read_theme(
        &mut self,
        id: String,
        dark_ui: bool,
        theme: Result<Value, String>,
        cx: &mut Context<Self>,
    ) {
        if self.contrib_theme_asked.as_ref() != Some(&id) {
            return;
        }
        let theme = match theme {
            Ok(theme) => theme,
            Err(error) => {
                self.push_syslog("error", "theme", &format!("failed to load {error}"));
                return;
            }
        };
        let shown = self.contrib_theme_id.as_ref() == Some(&id);
        if !crate::theme_sync::cache_contributed(&theme) && shown {
            return;
        }
        crate::theme_sync::apply_contributed(&theme, dark_ui, cx);
        self.theme = if dark_ui {
            kamin_theme::ThemeKind::Dark
        } else {
            kamin_theme::ThemeKind::Light
        };
        self.rebake_welcome_glow();
        crate::ui::webview_theme::push_live();
        // Persist как kamin.contributedThemeId оригинала; dark_ui
        // нужен буту из кэша (kind до чтения самой темы)
        crate::layout_store::save_patch(json!({
            "contributedThemeId": &id,
            "contributedThemeDarkUi": dark_ui,
        }));
        self.contrib_theme_id = Some(id);
    }
}
