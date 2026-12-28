//! Customize-режим (CustomizeMode + CustomizePanel 1:1, builtin-часть):
//! сайдбар = навигация (Settings/Design/Extensions/Logs/System), main-область
//! = панель с заголовком и телом. Settings — реальные prefs хоста
//! (kamin:prefs:get/set): background-тосты и удаление сессий без
//! подтверждения. Тела остальных панелей — в своих модулях.

pub use crate::ui::cz::nav::{PANELS, customize_nav};
pub use crate::ui::cz::page::contrib_page;

use crate::ui::cz::legacy::legacy_bridge_card;
use crate::ui::cz::page::page_header;
use crate::ui::cz::page::section;
use crate::ui::cz::page::title_for;
use crate::ui::cz::prefs::pref_row;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// Панель Customize в main-области. log_filter — инпут+значение фильтра
/// Logs/System (создаётся в root, как палитра).
#[allow(clippy::too_many_arguments)]
pub fn customize_panel(
    active: &str,
    // (backgroundToasts, skipDeleteConfirm); None = не загружены
    prefs: Option<(bool, bool)>,
    skip_paste_warning: bool,
    extensions: Option<&Vec<crate::ui::extensions_panel::ExtDesc>>,
    // Кэш иконок расширений (id → data-URL), как `iconCache` оригинала
    ext_icons: &std::collections::HashMap<String, Option<String>>,
    output: &crate::output_log::OutputChannels,
    system_log: &[crate::output_log::SysEntry],
    log_filter: Option<(&gpui::Entity<gpui_component::input::InputState>, String)>,
    // Каретка в поле поиска логов — :focus-within рамки
    log_filter_focused: bool,
    // Скролл тела Logs: stick-to-bottom
    logs_scroll: &gpui::ScrollHandle,
    syslog_level: &'static str,
    ext_status: &str,
    legacy_fp: Option<&crate::legacy_bridge::BridgeFootprint>,
    legacy_busy: bool,
    design: &crate::ui::design_samples::DesignState,
    // Живой семпл-инпут Design-страницы + его фокус (`.input:focus`)
    design_input: Option<&gpui::Entity<gpui_component::input::InputState>>,
    design_input_focused: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let (title, subtitle) = title_for(active);
    let body: AnyElement = match active {
        "settings" => {
            let loaded = prefs.is_some();
            let (toasts, skip_delete_confirm) = prefs.unwrap_or((true, false));
            div()
                .when_some(legacy_fp.and_then(|fp| legacy_bridge_card(fp, legacy_busy, tx, p)), |d, card| d.child(card))
                .flex()
                .flex_col()
                // `.root { gap: var(--space-4) }`
                .gap(px(m::SPACE_4))
                .child(section("Notifications", vec![pref_row(
                    "pref-toasts",
                    "backgroundToasts",
                    "Show background notifications when KaminADE is not focused",
                    "Raises a native, always-on-top toast when an agent is waiting for an answer or a session just finished and the window is minimised or in the background.",
                    toasts,
                    loaded,
                    tx,
                    p,
                )], p))
                .child(section("Sessions", vec![pref_row(
                    "pref-skip-delete-confirm",
                    "skipDeleteConfirm",
                    "Delete sessions and project folders without asking",
                    "Off (default) asks before a session — or a whole project folder with every session in it — is removed. Turn on to delete straight away. Files deleted from the file tree still ask.",
                    skip_delete_confirm,
                    loaded,
                    tx,
                    p,
                )], p))
                .child(section("Terminal", vec![pref_row(
                    "pref-skip-terminal-paste-warning",
                    "skipTerminalPasteWarning",
                    "Paste several lines into the terminal without asking",
                    "Off by default. KaminADE shows the text first, because every line break can run a command.",
                    skip_paste_warning,
                    true,
                    tx,
                    p,
                )], p))
                .into_any_element()
        }
        "design" => crate::ui::design_panel::design_panel(
            design,
            design_input,
            design_input_focused,
            tx,
            p,
        ),
        "extensions" => crate::ui::extensions_panel::extensions_panel(
            None, extensions, ext_icons, ext_status, tx, p,
        ),
        "logs" => crate::ui::logs_panel::logs_panel(
            output,
            log_filter,
            log_filter_focused,
            logs_scroll,
            tx,
            p,
        ),
        "system" => crate::ui::logs_panel::system_panel(
            system_log,
            log_filter,
            log_filter_focused,
            syslog_level,
            tx,
            p,
        ),
        _ => div()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(m::SPACE_2))
            .p(px(m::SPACE_7))
            .text_color(rgba(p.text_muted))
            .child("This page is unavailable.")
            .into_any_element(),
    };

    let act = (active == "extensions").then(|| crate::ui::extensions_panel::install(tx, p));
    div()
        .size_full()
        .flex()
        .flex_col()
        .min_h(px(0.))
        .child(
            page_header(SharedString::from(title), SharedString::from(subtitle), p)
                .relative()
                .children(act.map(|act| {
                    div()
                        .absolute()
                        .right(px(m::SPACE_6))
                        .bottom(px(m::SPACE_3))
                        .child(act)
                })),
        )
        .child(
            div()
                .relative()
                // Поэлементный кроп страниц Customize (parity/shots_drive.py)
                .child(crate::probe::registry::probe_area("cz-body"))
                // Each page is scrolled by itself.
                .id(SharedString::from(format!("cz-body-{active}")))
                .flex_1()
                .min_h(px(0.))
                // `.body { overflow-y: auto }`
                .overflow_y_scroll()
                .py(px(m::SPACE_4))
                .px(px(m::SPACE_6))
                .child(body),
        )
        .into_any_element()
}
