//! Wearing a theme or a set of file icons.

use super::{kind_of, name_of};
use crate::events::StyleEvent;
use crate::host_link::{self, ShellEvent};
use crate::icon_theme::{self, CATPPUCCIN, IconTheme, Icons, OUTLINE};
use crate::state::model::RootView;
use crate::theme::catalog::{IconPack, Theme};
use crate::theme::skins;
use gpui::Context;
use kamin_theme::ThemeKind;
use serde_json::{Value, json};

/// The host reads the file with all it includes.
pub(super) fn read_theme(path: &str) -> Result<Value, String> {
    host_link::client()
        .ok_or_else(|| "host is not connected".to_string())
        .and_then(|client| client.request("kamin:theme:read", vec![json!(path)]))
        .map_err(|error| format!("{path}: {error}"))
}

pub(super) fn read_icons(path: &str) -> Result<IconTheme, String> {
    host_link::client()
        .ok_or_else(|| "host is not connected".to_string())
        .and_then(|client| client.request("kamin:iconTheme:load", vec![json!(path)]))
        .map(|document| IconTheme::parse(&document))
        .map_err(|error| format!("{path}: {error}"))
}

impl RootView {
    pub(crate) fn choose_brightness(&mut self, choice: &'static str, cx: &mut Context<Self>) {
        self.style.choice = choice;
        crate::layout_store::save_patch(json!({ "themeChoice": choice }));
        let hours = match choice {
            "light" => ThemeKind::Light,
            "system" => crate::root::system_theme(cx),
            _ => ThemeKind::Dark,
        };
        self.wear_for(hours, cx);
    }

    /// The person took this theme: it is the one of its brightness from now on.
    pub(crate) fn choose_theme(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(dark) = self.style.theme(id).map(|theme| theme.dark) else {
            return;
        };
        self.style.wardrobe.wear(id, dark);
        self.style.wardrobe.save();
        self.choose_brightness(name_of(kind_of(dark)), cx);
    }

    /// Wear the theme chosen for this brightness.
    pub(crate) fn wear_for(&mut self, hours: ThemeKind, cx: &mut Context<Self>) {
        self.style.hours = hours;
        let theme = self.style.theme(self.style.worn()).cloned();
        match theme {
            Some(theme) if theme.path.is_empty() => self.wear_own(hours, cx),
            Some(theme) => self.request_theme(theme, cx),
            // Its extension was removed or switched off.
            None if self.style.known => {
                self.style.wardrobe.forget(hours);
                self.style.wardrobe.save();
                self.wear_own(hours, cx);
            }
            // Its extension is still being loaded.
            None => {}
        }
    }

    /// One of the two palettes of the program.
    fn wear_own(&mut self, hours: ThemeKind, cx: &mut Context<Self>) {
        self.style.asked = None;
        if self.style.worn.is_none() && self.theme == hours {
            return;
        }
        kamin_theme::set_contributed(None);
        crate::ui::webview_theme::set_contrib_colors(None);
        crate::theme_sync::set_contrib_syntax(None);
        // The next start would wear it again.
        let _ = std::fs::remove_file(crate::theme_sync::theme_cache_path());
        crate::layout_store::save_patch(json!({ "contributedThemeId": Value::Null }));
        crate::theme_sync::apply(hours, cx);
        self.worn_now(None, hours);
    }

    fn request_theme(&mut self, theme: Theme, cx: &mut Context<Self>) {
        self.style.asked = Some(theme.id.clone());
        if let Some(document) = skins::document(&theme.path) {
            return self.wear_read(theme.id, theme.dark, Ok(document), cx);
        }
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let read = read_theme(&theme.path);
            let event = StyleEvent::ThemeRead(theme.id, theme.dark, read);
            let _ = tx.try_send(ShellEvent::Style(event));
        });
    }

    pub(crate) fn wear_read(
        &mut self,
        id: String,
        dark: bool,
        theme: Result<Value, String>,
        cx: &mut Context<Self>,
    ) {
        if self.style.asked.as_ref() != Some(&id) {
            return;
        }
        let theme = match theme {
            Ok(theme) => theme,
            Err(error) => {
                self.push_syslog("error", "theme", &format!("failed to load {error}"));
                return;
            }
        };
        // The one on the screen is worn again only when its file has changed.
        let changed = crate::theme_sync::cache_contributed(&theme);
        if self.style.worn.as_ref() == Some(&id) && !changed {
            return;
        }
        crate::theme_sync::apply_contributed(&theme, dark, cx);
        crate::layout_store::save_patch(json!({
            "contributedThemeId": &id,
            "contributedThemeDarkUi": dark,
        }));
        self.worn_now(Some(id), kind_of(dark));
    }

    fn worn_now(&mut self, id: Option<String>, theme: ThemeKind) {
        self.style.worn = id;
        self.theme = theme;
        self.theme_changed();
        // Pages take it from a message, they are not loaded again.
        crate::ui::webview_theme::push_live();
    }

    /// What the extensions bring. The first time the theme on the screen is
    /// compared with its file: an update may have changed it.
    pub(crate) fn themes_of_extensions(&mut self, list: Vec<Theme>, cx: &mut Context<Self>) {
        let first = !self.style.known;
        self.style.known |= !list.is_empty();
        self.style.themes = skins::all();
        self.style.themes.extend(list);
        let worn = self.style.theme(self.style.worn());
        let gone = worn.is_none();
        let ours = worn
            .is_some_and(|theme| theme.path.is_empty() || skins::document(&theme.path).is_some());
        if self.style.known && (gone || first && !ours) {
            self.wear_for(self.style.hours, cx);
        }
    }

    pub(crate) fn icons_of_extensions(&mut self, list: Vec<IconPack>) {
        // The registry of the extensions is here: slots forget the tools that
        // nobody has.
        if self.activity.prune_unknown() {
            self.save_activity();
        }
        self.style.packs = icon_theme::own_packs();
        self.style.packs.extend(list);
        let kept = crate::layout_store::load_raw_key("iconThemeId");
        if self.style.icons_asked.is_none()
            && let Some(id) = kept.as_ref().and_then(Value::as_str)
            && id != self.style.icons
        {
            self.choose_icons(id);
        }
    }

    pub(crate) fn choose_icons(&mut self, id: &str) {
        let Some(pack) = self.style.packs.iter().find(|pack| pack.id == id) else {
            return;
        };
        let (id, path) = (pack.id.clone(), pack.path.clone());
        self.style.icons_asked = Some(id.clone());
        match id.as_str() {
            CATPPUCCIN => return self.icons_ready(id, Icons::Catppuccin),
            OUTLINE => return self.icons_ready(id, Icons::Outline),
            _ => {}
        }
        let tx = self.tx.clone();
        std::thread::spawn(move || match read_icons(&path) {
            Ok(theme) => {
                let event = StyleEvent::IconsRead(id, Box::new(theme));
                let _ = tx.try_send(ShellEvent::Style(event));
            }
            Err(error) => eprintln!("[icons] {error}"),
        });
    }

    pub(crate) fn icons_ready(&mut self, id: String, icons: Icons) {
        if self.style.icons_asked.as_ref() != Some(&id) {
            return;
        }
        icon_theme::set_active(icons);
        let kept = (id != CATPPUCCIN).then_some(&id);
        crate::layout_store::save_patch(json!({ "iconThemeId": kept }));
        self.style.icons = id;
    }
}
