//! AssetSource: вшитые SVG-иконки (Phosphor d-строки из tool-icon-paths.ts,
//! сгенерированы в assets/icons/*.svg). gpui svg() красит currentColor
//! через .text_color() — как <ToolIcon> в kamin-ide.

use std::borrow::Cow;

use anyhow::Result;
use gpui::{AssetSource, SharedString};

pub struct Assets;

macro_rules! icon {
    ($name:literal) => {
        (
            concat!("icons/", $name, ".svg"),
            include_bytes!(concat!("../assets/icons/", $name, ".svg")).as_slice(),
        )
    };
}

const ICONS: &[(&str, &[u8])] = &[
    icon!("folders"),
    icon!("tree-view"),
    icon!("search"),
    icon!("warning"),
    icon!("terminal"),
    icon!("gear"),
    icon!("panel-left"),
    icon!("kaminoid"),
    icon!("shield-dark"),
    icon!("shield-light"),
    icon!("ui/arrow-left"),
    icon!("ui/arrow-right"),
    icon!("ui/arrow-up"),
    icon!("ui/blocks"),
    icon!("ui/bot"),
    icon!("ui/bug"),
    icon!("ui/check"),
    icon!("ui/chevron-down"),
    icon!("ui/chevron-left"),
    icon!("ui/chevron-right"),
    icon!("ui/chevron-up"),
    icon!("ui/chevrons-down-up"),
    icon!("ui/chevrons-up-down"),
    icon!("ui/circle"),
    icon!("ui/circle-check"),
    icon!("ui/circle-dot"),
    icon!("ui/circle-slash"),
    icon!("ui/circle-x"),
    icon!("ui/triangle-alert"),
    icon!("ui/contrast"),
    icon!("ui/copy"),
    icon!("ui/download"),
    icon!("ui/ellipsis"),
    icon!("ui/eye"),
    icon!("ui/file-code"),
    icon!("ui/file-json"),
    icon!("ui/file-pen-line"),
    icon!("ui/file-text"),
    icon!("ui/folder"),
    icon!("ui/folder-open"),
    icon!("ui/folder-tree"),
    icon!("ui/globe"),
    icon!("ui/image-plus"),
    icon!("ui/layout-panel-left"),
    icon!("ui/list-todo"),
    icon!("ui/list-tree"),
    icon!("ui/list-x"),
    icon!("ui/message-square"),
    icon!("ui/message-square-full"),
    icon!("ui/minus"),
    icon!("ui/moon"),
    icon!("ui/palette"),
    icon!("ui/panel-left"),
    icon!("ui/panel-right"),
    icon!("ui/paperclip"),
    icon!("ui/pin"),
    icon!("ui/plus"),
    icon!("ui/power"),
    icon!("ui/rotate-cw"),
    icon!("ui/search"),
    icon!("ui/settings-2"),
    icon!("ui/shield"),
    icon!("ui/square"),
    icon!("ui/square-pen"),
    icon!("ui/square-terminal"),
    icon!("ui/sun"),
    icon!("ui/terminal"),
    icon!("ui/trash-2"),
    icon!("ui/unplug"),
    icon!("ui/wrench"),
    icon!("ui/x"),
    icon!("panel-slot-main"),
    icon!("panel-slot-main-bottom"),
    icon!("panel-slot-center"),
    icon!("panel-slot-center-bottom"),
    icon!("panel-slot-right"),
    icon!("panel-slot-right-top"),
    icon!("panel-slot-right-bottom"),
    // Панель поиска редактора рисуется ВЕНДОРНЫМ `Input` и просит иконки по
    // путям `IconName` (`gpui-component/src/icon.rs`). Крейт их не поставляет
    // — без этих файлов кнопки «замена», «дальше/назад», «закрыть» и «регистр»
    // не рисуются вовсе: пустой бар, найдено юзером
    icon!("chevron-left"),
    icon!("chevron-right"),
    icon!("chevron-down"),
    icon!("chevron-up"),
    icon!("close"),
    icon!("replace"),
    icon!("case-sensitive"),
];

impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        Ok(ICONS
            .iter()
            .chain(crate::ui::icons::CAT_ICONS.iter())
            .find(|(p, _)| *p == path)
            .map(|(_, bytes)| Cow::Borrowed(*bytes)))
    }

    fn list(&self, prefix: &str) -> Result<Vec<SharedString>> {
        Ok(ICONS
            .iter()
            .chain(crate::ui::icons::CAT_ICONS.iter())
            .filter(|(p, _)| p.starts_with(prefix))
            .map(|(p, _)| SharedString::from(*p))
            .collect())
    }
}
