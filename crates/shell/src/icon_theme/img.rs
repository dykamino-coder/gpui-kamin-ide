//! Картинки icon-темы: файл, папка, ассет.

use crate::icon_theme::{IconTheme, files};
use crate::theme::catalog::IconPack;
use kamin_theme::{Color, Palette};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};

/// In the place of an icon that is still read from its file.
static BLANK: LazyLock<Arc<gpui::RenderImage>> = LazyLock::new(|| {
    let frame = image::Frame::new(image::RgbaImage::new(1, 1));
    Arc::new(gpui::RenderImage::new([frame]))
});

/// The sets that come with the program.
pub(crate) const CATPPUCCIN: &str = "kamin.catppuccin";
pub(crate) const OUTLINE: &str = "kamin.outline";
/// What the card of a set shows: a folder, then files.
pub(crate) const SAMPLE: [&str; 4] = ["src", "main.ts", "Cargo.toml", "README.md"];

pub(crate) enum Icons {
    Catppuccin,
    /// The outline icons of the interface.
    Outline,
    /// Of an extension.
    Theme(Box<IconTheme>),
}

static ACTIVE: Mutex<Icons> = Mutex::new(Icons::Catppuccin);

pub(crate) fn set_active(icons: Icons) {
    *active() = icons;
    // Иконки живут в статике: кэшируемые панели узнают о смене только по
    // поколению оформления.
    kamin_theme::bump_generation();
}

fn active() -> std::sync::MutexGuard<'static, Icons> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn own_packs() -> Vec<IconPack> {
    [
        (OUTLINE, "Kamin", "Built in"),
        (CATPPUCCIN, "Catppuccin", "Catppuccin Icons"),
    ]
    .map(|(id, name, from)| IconPack {
        id: id.into(),
        name: name.into(),
        from: from.into(),
        path: String::new(),
    })
    .into()
}

/// The icons on the card of a set of the program. `ink`: of the card.
pub(crate) fn sample_imgs(id: &str, ink: Color) -> Vec<gpui::Img> {
    let [folder, files @ ..] = SAMPLE;
    if id == OUTLINE {
        return std::iter::once("icons/ui/folder.svg")
            .chain(files.map(outline_of))
            .map(|asset| outline_img(asset, ink))
            .collect();
    }
    let icons = Icons::Catppuccin;
    std::iter::once(icons.folder(folder, false, false, ink))
        .chain(files.map(|name| icons.file(name, ink)))
        .collect()
}

/// An icon of a set of an extension.
pub(crate) fn path_img(path: PathBuf) -> gpui::Img {
    img_of(path)
}

/// The icon of the interface that stands for a kind of file.
fn outline_of(name: &str) -> &'static str {
    let name = name.to_ascii_lowercase();
    match name.rsplit('.').next().unwrap_or_default() {
        "json" | "jsonc" | "toml" | "yaml" | "yml" | "lock" => "icons/ui/file-json.svg",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg" | "avif" => {
            "icons/ui/image.svg"
        }
        "sh" | "ps1" | "bat" | "cmd" | "bash" => "icons/ui/terminal.svg",
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "go" | "c" | "h" | "cpp"
        | "hpp" | "cs" | "java" | "kt" | "swift" | "rb" | "php" | "lua" | "css" | "scss"
        | "less" | "html" | "htm" | "xml" | "vue" | "svelte" | "sql" | "glsl" | "wgsl" | "hlsl" => {
            "icons/ui/file-code.svg"
        }
        _ => "icons/ui/file-text.svg",
    }
}

fn outline_img(asset: &'static str, ink: Color) -> gpui::Img {
    let [r, g, b] = [ink.r, ink.g, ink.b].map(|v| (v * 255.0).round() as u8);
    let ink = format!("#{r:02x}{g:02x}{b:02x}");
    let load = || {
        let bytes = gpui::AssetSource::load(&crate::assets::Assets, asset).ok()??;
        let source = String::from_utf8(bytes.into_owned()).ok()?;
        Some(source.replace("#000", &ink).into_bytes())
    };
    match crate::icon_raster::raster_svg(&format!("{asset}{ink}"), false, load) {
        Some(image) => gpui::img(image),
        None => gpui::img(gpui::SharedString::from(asset)),
    }
}

impl Icons {
    fn file(&self, name: &str, ink: Color) -> gpui::Img {
        let hit = match self {
            Self::Outline => return outline_img(outline_of(name), ink),
            Self::Catppuccin => None,
            Self::Theme(theme) => theme.resolve_file(name, kamin_theme::current_is_light()),
        };
        match hit {
            Some(path) => img_of(path),
            None => asset_img(crate::ui::icons::file_icon(name)),
        }
    }

    fn folder(&self, name: &str, open: bool, is_root: bool, ink: Color) -> gpui::Img {
        let hit = match self {
            Self::Outline if open => return outline_img("icons/ui/folder-open.svg", ink),
            Self::Outline => return outline_img("icons/ui/folder.svg", ink),
            Self::Catppuccin => None,
            Self::Theme(theme) => {
                theme.resolve_folder(name, open, is_root, kamin_theme::current_is_light())
            }
        };
        match hit {
            Some(path) => img_of(path),
            None => asset_img(crate::ui::icons::folder_icon(name, open)),
        }
    }
}

/// Ассет или диск → `Img` через СИНХРОННЫЙ пре-декод (`icon_raster`): готовая
/// текстура вместо асинхронной цепочки image_cache (пустые квадраты/краш).
/// Светлая тема — фильтр оригинала `saturate(3.2) brightness(0.7)`
/// (`TreeIcon.module.css:6`) применяется К ПИКСЕЛЯМ растра внутри
/// icon_raster: переписывание hex в SVG-исходнике ломало `url(#id)`-ссылки
/// и дефы — иконки светлой темы разваливались (скрин юзера). Ключ кэша
/// включает вариант темы.
fn img_of(path: PathBuf) -> gpui::Img {
    let light = kamin_theme::current_is_light();
    // Пре-декод умеет только SVG; растровые иконки contributed-тем (png)
    // остаются на старом пути.
    if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
    {
        match files::picture(&path, light) {
            Some(Some(im)) => return gpui::img(im),
            Some(None) => {}
            None => return gpui::img(BLANK.clone()),
        }
    }
    gpui::img(path)
}
fn asset_img(asset: &'static str) -> gpui::Img {
    let light = kamin_theme::current_is_light();
    let key = format!("{asset}#{}", u8::from(light));
    if let Some(im) = crate::icon_raster::raster_svg(&key, light, || {
        crate::ui::icons::CAT_ICONS
            .iter()
            .find(|(p, _)| *p == asset)
            .map(|(_, b)| b.to_vec())
    }) {
        return gpui::img(im);
    }
    gpui::img(gpui::SharedString::from(asset))
}
/// The icon of a file in the set the person chose. `p`: of what it stands on.
pub fn file_img(name: &str, p: &Palette) -> gpui::Img {
    active().file(name, p.text_secondary)
}
/// The same for a folder. `is_root`: the folder of the project.
pub fn folder_img(name: &str, open: bool, is_root: bool, p: &Palette) -> gpui::Img {
    active().folder(name, open, is_root, p.text_secondary)
}
