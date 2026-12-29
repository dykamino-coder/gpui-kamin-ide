//! Синхронизация темы gpui-component с палитрой KaminIDE: Theme::change
//! (полный dark/light сет, включая highlight-тему редактора) + наши
//! оверрайды (скроллбары, инпуты, сплиттеры). Вызывается на старте и при
//! смене темы (Appearance-поповер). Здесь — константы resolve-порта, кэш
//! темы и вход contributed-темы; переклад компонентов в `components`,
//! tokenColors → подсветка в `syntax`.
//!
//! Contributed-маппер — ПОЛНЫЙ порт contributed-theme-resolve.ts:
//! elevation-ramp из авторских нейтральных поверхностей (backdrop → panel →
//! card → overlay, якорь на editor.background, light-темы инвертируют),
//! accent = самый НАСЫЩЕННЫЙ кандидат, muted/disabled — blend при отсутствии.

mod components;
pub(crate) mod scrollbar;
mod syntax;
#[cfg(test)]
mod tests;

pub use components::apply;
pub use syntax::set_contrib_syntax;

use crate::theme::resolve::resolve_palette;
use gpui::App;
use kamin_theme::{Color, ThemeKind};
use syntax::token_colors_to_syntax;

// Блендинг отсутствующих ключей (доли пути fg→bg) — как в оригинале
pub(crate) const MUTED_T: f32 = 0.42;
pub(crate) const DISABLED_T: f32 = 0.62;
pub(crate) const NEUTRAL_MAX_CHROMA: f32 = 0.25;
pub(crate) const MID_L: f32 = 0.5;
pub(crate) const MIN_SEP: f32 = 0.03;
pub(crate) const BACKDROP_NUDGE: f32 = 0.4;
pub(crate) const PANEL_NUDGE: f32 = 0.12;
pub(crate) const SURFACE_MAX_STEP: f32 = 0.09;
pub(crate) const OVERLAY_MAX_STEP: f32 = 0.13;

pub(crate) const BLACK: Color = Color::hex(0x000000);
pub(crate) const WHITE: Color = Color::hex(0xffffff);

/// Файл-кэш последней применённой contributed-темы: применяется СИНХРОННО на
/// старте, до загрузки расширения-поставщика — иначе бут шёл на дефолтной
/// теме до прихода реестра (жалоба юзера).
pub fn theme_cache_path() -> std::path::PathBuf {
    let (_, cache) = crate::host_link::data_dirs();
    cache.join("theme-cache.json")
}

/// The theme the last run was left in, unless it was one of the two palettes of
/// the program: its id, whether it is dark, the whole document.
pub(crate) fn kept_theme() -> Option<(String, bool, serde_json::Value)> {
    let id = crate::layout_store::load_raw_key("contributedThemeId")?;
    let id = id.as_str()?.to_string();
    let dark = crate::layout_store::load_raw_key("contributedThemeDarkUi")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    // Ours may be newer than what was kept of it.
    let ours = crate::theme::skins::document_of(&id);
    let document = ours.or_else(|| {
        let kept = std::fs::read_to_string(theme_cache_path()).ok()?;
        serde_json::from_str(&kept).ok()
    })?;
    Some((id, dark, document))
}

/// Before the first frame. `false`: the palettes of the program are worn.
pub fn apply_kept(cx: &mut App) -> bool {
    let Some((_, dark, theme)) = kept_theme() else {
        return false;
    };
    apply_contributed(&theme, dark, cx);
    true
}

/// The colours of the whole window in a theme.
pub(crate) fn palette_of(theme: &serde_json::Value, dark: bool) -> kamin_theme::Palette {
    let base = if dark {
        ThemeKind::Dark
    } else {
        ThemeKind::Light
    };
    let own = *base.palette_base();
    crate::theme::skins::palette(theme, dark, own).unwrap_or_else(|| {
        let colors = theme.get("colors").cloned().unwrap_or_default();
        resolve_palette(&colors, dark, own)
    })
}

/// Запомнить тему для следующего старта. false — в кэше уже она.
pub fn cache_contributed(theme: &serde_json::Value) -> bool {
    let (cache, text) = (theme_cache_path(), theme.to_string());
    if std::fs::read_to_string(&cache).is_ok_and(|old| old == text) {
        return false;
    }
    if let Err(error) = crate::atomic_file::replace(&cache, text.as_bytes()) {
        eprintln!("[theme] cache {}: {error}", cache.display());
    }
    true
}

/// Contributed VS Code-тема: JSON colors → Palette через полный resolve-порт.
/// Файл читает и собирает хост (`kamin:theme:read`): `include`, комментарии,
/// `.tmTheme` и старый формат `settings` разбираются там, в одном месте.
pub fn apply_contributed(v: &serde_json::Value, dark_ui: bool, cx: &mut App) {
    let colors = v.get("colors").cloned().unwrap_or_default();
    let base = if dark_ui {
        ThemeKind::Dark
    } else {
        ThemeKind::Light
    };
    let p = palette_of(v, dark_ui);
    kamin_theme::set_contributed(Some(p));
    // Вебвью получают СЫРУЮ colors-семью темы поверх дефолтов (как оригинал
    // пробрасывает --vscode-* в webview) — рамп-палитра тут не годится:
    // чат вязался на backdrop вместо editor.background (скрин юзера).
    crate::ui::webview_theme::set_contrib_colors(colors.as_object().map(|m| {
        m.iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
            .collect()
    }));
    // tokenColors → подсветка gpui-редактора (#71); apply() ниже вольёт
    // оверлей в highlight-тему.
    set_contrib_syntax(token_colors_to_syntax(v));
    apply(base, cx);
}

/// Keep invalidation next to publication so a queued writer can order both.
pub(crate) fn forget_cached() {
    let _ = std::fs::remove_file(theme_cache_path());
}
