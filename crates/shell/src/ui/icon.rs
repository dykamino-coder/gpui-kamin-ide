//! Codicon-глифы (@vscode/codicons, тот же ttf, что шипит kamin-ide).
//! Мапа id→глиф пополняется по мере надобности (contributions — фаза exthost).

use gpui::prelude::*;
use gpui::{Div, div, px};

pub const CHROME_CLOSE: &str = "\u{eab8}";
pub const CHROME_MAXIMIZE: &str = "\u{eab9}";
pub const CHROME_MINIMIZE: &str = "\u{eaba}";
pub const CHROME_RESTORE: &str = "\u{eabb}";

/// Кодикон с динамическим глифом (из `codicon_map`): та же геометрия, что у
/// `codicon()`, но глиф не обязан быть `'static`.
pub fn codicon_str(glyph: &str, font_px: f32) -> Div {
    div()
        .font_family("codicon")
        .w(px(font_px))
        .h(px(font_px))
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(font_px))
        .child(glyph.to_string())
}

/// Кодикон. Бокс = кегль: в браузере `<i class="codicon">` — инлайн, его
/// ширина равна advance глифа, а у codicon-шрифта advance ровно 1em. Жёсткие
/// 16×16 добавляли лишние 4px к слоту при шрифте 12 (пилюля search
/// 163.2 против 157.6, зазор иконка→текст 19.2 против 16.8).
pub fn codicon(glyph: &'static str, font_px: f32) -> Div {
    div()
        .font_family("codicon")
        .w(px(font_px))
        .h(px(font_px))
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(font_px))
        .child(glyph)
}

/// `data:image/<fmt>;base64,<...>` → картинка для `gpui::img`.
/// Ветка `isImageIcon` оригинала (`signals/activity.ts:89`) принимает и
/// `data:`; движок сам такие URI не декодирует.
/// Extension icons are drawn on every frame, so the decoded picture is kept: an
/// icon is decoded once, and its texture stays the same.
pub fn data_uri_image(uri: &str) -> Option<std::sync::Arc<gpui::Image>> {
    /// More than all icons of a window; a leftover of replaced ones never grows past it.
    const MAX_ICONS: usize = 256;
    thread_local! {
        static ICONS: std::cell::RefCell<std::collections::HashMap<String, Option<std::sync::Arc<gpui::Image>>>> =
            Default::default();
    }
    if !uri.starts_with("data:") {
        return None;
    }
    ICONS.with_borrow_mut(|icons| {
        if let Some(known) = icons.get(uri) {
            return known.clone();
        }
        if icons.len() >= MAX_ICONS {
            icons.clear();
        }
        let image = decode_data_uri(uri);
        icons.insert(uri.to_string(), image.clone());
        image
    })
}

fn decode_data_uri(uri: &str) -> Option<std::sync::Arc<gpui::Image>> {
    use base64::Engine as _;
    let rest = uri.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    if !meta.contains("base64") {
        return None;
    }
    let format = match meta.split(';').next()?.trim() {
        "image/png" => gpui::ImageFormat::Png,
        "image/jpeg" | "image/jpg" => gpui::ImageFormat::Jpeg,
        "image/webp" => gpui::ImageFormat::Webp,
        "image/gif" => gpui::ImageFormat::Gif,
        "image/bmp" => gpui::ImageFormat::Bmp,
        "image/svg+xml" => gpui::ImageFormat::Svg,
        _ => return None,
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .ok()?;
    Some(std::sync::Arc::new(gpui::Image::from_bytes(format, bytes)))
}

/// An outline icon of the interface: a file of `assets/icons/ui`. It takes the
/// colour of `text_color` and nothing from its parent.
pub(crate) fn ui_icon(name: &str, side: f32) -> gpui::Svg {
    gpui::svg()
        .path(gpui::SharedString::from(format!("icons/ui/{name}.svg")))
        .flex_shrink_0()
        .size(gpui::px(side))
}

/// The shield on a dark and on a light ground.
const MARKS: [&str; 2] = ["icons/shield-dark.svg", "icons/shield-light.svg"];

/// Read ahead of the first frame, which would have an empty corner without it.
pub(crate) fn prepare_mark(cx: &mut gpui::App) {
    for path in MARKS {
        let _ = cx.fetch_asset::<gpui::ImgResourceLoader>(&gpui::Resource::Embedded(path.into()));
    }
}

/// The shield of the program, `side` high: white on dark, blue on light.
pub(crate) fn mark(side: f32) -> gpui::Img {
    gpui::img(MARKS[usize::from(kamin_theme::current_is_light())])
        .h(px(side))
        .w(px(side * 80.0 / 92.0))
}

#[cfg(test)]
mod tests {
    use super::data_uri_image;

    #[test]
    fn an_icon_is_decoded_once() {
        let uri = "data:image/png;base64,iVBORw0KGgo=";
        let first = data_uri_image(uri).unwrap();
        assert!(std::sync::Arc::ptr_eq(
            &first,
            &data_uri_image(uri).unwrap()
        ));
        assert!(data_uri_image("data:image/png,raw").is_none());
        assert!(data_uri_image("extensions").is_none());
    }
}
