//! Единственный источник размеров (правило №0, plan/22).
//! Значения ДОСЛОВНО из kamin-ide 0.2.87: layout-tokens.css + constants.ts (plan/20 §6, plan/30).
//! Ни одного магического числа в компонентах — только ссылки сюда.

pub mod controls;
mod islands;
pub mod layout_math;

pub use islands::*;

// ── Окно (plan/10) ──────────────────────────────────────────────
pub const WINDOW_DEFAULT_WIDTH: f32 = 1400.0;
pub const WINDOW_DEFAULT_HEIGHT: f32 = 900.0;
pub const WINDOW_MIN_WIDTH: f32 = 800.0;
pub const WINDOW_MIN_HEIGHT: f32 = 600.0;

// ── Frame of the window ─────────────────────────────────────────
/// The strip with the session tabs, right of the sidebar.
pub const TITLEBAR_HEIGHT: f32 = 66.0;
pub const LEFT_RAIL_WIDTH: f32 = 66.0;
pub const RIGHT_RAIL_WIDTH: f32 = 58.0;
pub const PRIMARY_SIDEBAR_WIDTH: f32 = 290.0;
/// The head of a panel, and the row of a tool under it.
pub const PANEL_HEAD: f32 = 56.0;
/// A tool on the wallpaper reserves the same inset as a framed tool.
pub const PANEL_EDGE: f32 = 1.0;
pub const PANEL_ROW: f32 = 40.0;
/// The width of the zone in which the pointer takes a handle between panels.
pub const HANDLE: f32 = 8.0;

/// The height of the panels in a window of the height `window`.
pub fn body_height(window: f32) -> f32 {
    (window - TITLEBAR_HEIGHT - status_height() - 2.0 * gap()).max(0.0)
}

/// Пол вьюпорта адаптера (`layout-autosave.ts:170-171`): свёрнутое окно
/// рапортует крошечные размеры, и такой кадр обрабатывать нельзя.
pub const VIEWPORT_MIN_FLOOR_W: f32 = 500.0;
pub const VIEWPORT_MIN_FLOOR_H: f32 = 400.0;
/// The names of chats are readable from this width of the sidebar on.
pub const SIDEBAR_MIN_WIDTH: f32 = 200.0;
/// A shorter wait is not announced: its sign would only flash.
pub const WAIT_QUIET: std::time::Duration = std::time::Duration::from_millis(400);
/// A wait that lasts longer than this is named in a chat (`LONG_MS` of the pages).
pub const WAIT_LONG: std::time::Duration = std::time::Duration::from_secs(3);
/// The sign of a waiting chat stands in the middle of what is above this strip of its panel.
pub const WAIT_FOOT: f32 = 125.0;
/// `RESIZE_SETTLE_MS` — адаптер реагирует на УСТОЯВШИЙСЯ размер окна.
pub const RESIZE_SETTLE: std::time::Duration = std::time::Duration::from_millis(80);

pub const ICON_BUTTON_TITLEBAR: f32 = 38.0;

// ── Радиусы ─────────────────────────────────────────────────────
pub const RADIUS_XS: f32 = 4.0;
pub const RADIUS_SM: f32 = 8.0;
/// Rows of the sidebar, fields and buttons of the frame.
pub const RADIUS_ITEM: f32 = 11.0;
pub const RADIUS_MD: f32 = 12.0;
/// Popovers and dialogs.
pub const RADIUS_LG: f32 = 16.0;

// ── Шрифтовая шкала (едина с Bridge webview, Claude & Codex) ────
// Шкала Claude desktop, общая для оболочки и Bridge webview (`--fs-*` в
// `webview/src/theme/variables.css`): 14 px — подписи, строки, вкладки,
// меню, кнопки; 12 px — вторичный текст (бейджи, время, счётчики,
// подсказки, статус-бар). Мельче 12 px текста интерфейса нет.
pub const FS_LABEL: f32 = 14.0;
pub const FS_SECONDARY: f32 = 12.0;
pub const FS_XS: f32 = FS_SECONDARY;
pub const FS_SM: f32 = FS_LABEL;
pub const FS_MD: f32 = FS_TITLE;
pub const FS_LG: f32 = 16.0;
pub const FS_XL: f32 = 20.0;
/// The name of a panel, its tabs and its lines.
pub const FS_TITLE: f32 = 15.0;
pub const FS_TAB: f32 = 13.0;
pub const FS_LINE: f32 = 13.5;
pub const EDITOR_FONT_SIZE: f32 = 13.0;
pub const EDITOR_LINE_HEIGHT: f32 = 21.0;

// ── Spacing-шкала ───────────────────────────────────────────────
pub const SPACE_1: f32 = 4.0;
pub const SPACE_2: f32 = 8.0;
pub const SPACE_3: f32 = 12.0;
pub const SPACE_4: f32 = 16.0;
pub const SPACE_5: f32 = 20.0;
pub const SPACE_6: f32 = 24.0;
pub const SPACE_7: f32 = 28.0;

// ── Сайдбар (единая плотность с браузерным Bridge) ──────────────
pub const SIDEBAR_ROW_HEIGHT: f32 = 40.0;
pub const SIDEBAR_HEADER_HEIGHT: f32 = 40.0;
pub const SIDEBAR_ACTION_HEIGHT: f32 = 40.0;
pub const SIDEBAR_STYLE_BOTTOM: f32 = 10.0;
pub const RAIL_BOTTOM: f32 = 14.0;
pub const SIDEBAR_FONT_SIZE: f32 = 14.3;
pub const SIDEBAR_ROW_PAD_X: f32 = 11.0;
/// Content edge shared by list rows, group titles, rules and toolbar actions.
pub const SIDEBAR_INSET: f32 = SPACE_2 + SIDEBAR_ROW_PAD_X;
/// Keep an eight to ten pixel step between the folder and its children's text. At the
/// narrow end the space around both folder icons yields, never the step.
pub const PROJECT_ICON: f32 = SPACE_4;
pub fn project_gap(width: f32) -> f32 {
    let spare = (width - SIDEBAR_MIN_WIDTH).max(0.0);
    (SPACE_3 / 4.0 + spare / SPACE_2).round().min(SPACE_2)
}

/// At minimum width, give six pixels back to the label on pinned rows.
pub fn chat_gap(project_gap: f32) -> f32 {
    SPACE_2 + ((project_gap - SPACE_1).max(0.0) / 2.0).round()
}

pub fn chat_indent(gap: f32) -> f32 {
    PROJECT_ICON + gap * 3.0
}
pub const SIDEBAR_ROW_RADIUS: f32 = RADIUS_ITEM;

// ── Сплиты/клампы (plan/30) ───────────────────────
pub const PANEL_MIN_SIZE: f32 = 100.0;
pub const MAIN_SPLIT_MIN: f32 = 0.2;
pub const MAIN_SPLIT_MAX: f32 = 0.85;
pub const RIGHT_SPLIT_DEFAULT: f32 = 0.55;
pub const RIGHT_SPLIT_MIN: f32 = 0.15;
pub const RIGHT_SPLIT_MAX: f32 = 0.85;
pub const FILE_RATIO_MIN: f32 = 0.05;
pub const FILE_RATIO_MAX: f32 = 0.6;
pub const BOTTOM_RATIO_MIN: f32 = 0.1;
/// `BOTTOM_PANE_MIN_HEIGHT_PX` (`constants.ts`) — жёсткий минимум нижней
/// карты файловой колонки в ПИКСЕЛЯХ (у нас была только доля, ревью ц.19)
pub const BOTTOM_PANE_MIN_HEIGHT: f32 = 100.0;
pub const BOTTOM_RATIO_MAX: f32 = 0.8;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_panels_take_what_the_bars_and_gaps_leave() {
        assert_eq!(body_height(900.0), 900.0 - 66.0 - 36.0 - 16.0);
        assert_eq!(body_height(50.0), 0.0);
    }

    #[test]
    fn typography_and_sidebar_tokens() {
        assert_eq!(FS_LABEL, 14.0);
        assert_eq!(FS_SECONDARY, 12.0);
        assert_eq!(FS_XS, FS_SECONDARY);
        assert_eq!(FS_SM, FS_LABEL);
        assert!(
            [FS_XS, FS_SM, FS_MD, FS_LG, FS_XL]
                .windows(2)
                .all(|pair| pair[0] < pair[1])
        );
        assert_eq!(FS_LG, 16.0);
        assert_eq!(FS_XL, 20.0);
        assert_eq!(SIDEBAR_ROW_HEIGHT, 40.0);
        assert_eq!(SIDEBAR_HEADER_HEIGHT, 40.0);
        assert_eq!(SIDEBAR_ACTION_HEIGHT, 40.0);
        assert_eq!(SIDEBAR_ROW_RADIUS, RADIUS_ITEM);
    }
}
