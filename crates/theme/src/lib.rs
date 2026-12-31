//! kamin-theme: палитры + цветовые примитивы (plan/20).
//! Чистый крейт (без gpui) — конверсия в gpui::Rgba живёт в shell.

pub mod chat;
pub mod color;
pub mod palette;

pub use color::Color;
pub use palette::{DARK, Glass, LIGHT, Palette};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeKind {
    Dark,
    Light,
}

impl ThemeKind {
    /// Базовая палитра kind'а; активная contributed-тема (если задана)
    /// перекрывает её целиком.
    pub fn palette(self) -> &'static Palette {
        if let Some(p) = contributed() {
            return p;
        }
        match self {
            ThemeKind::Dark => &DARK,
            ThemeKind::Light => &LIGHT,
        }
    }

    /// The palette for text and marks that lie on the picture of the window.
    pub fn on_glass(self) -> &'static Palette {
        &self.dressed().on_glass
    }

    /// The palette for what lies on a panel, through which the picture is seen.
    pub fn on_panel(self) -> &'static Palette {
        &self.dressed().on_panel
    }

    fn dressed(self) -> &'static Dressed {
        static BASE: LazyLock<[Dressed; 2]> = LazyLock::new(|| [DARK, LIGHT].map(Dressed::new));
        dressed().unwrap_or_else(|| &BASE[usize::from(self == ThemeKind::Light)])
    }

    /// Базовая палитра БЕЗ учёта contributed (для построения оверрайдов).
    pub fn palette_base(self) -> &'static Palette {
        match self {
            ThemeKind::Dark => &DARK,
            ThemeKind::Light => &LIGHT,
        }
    }
}

use std::sync::LazyLock;
use std::sync::atomic::{AtomicPtr, AtomicU8, Ordering};

/// A palette and what becomes of it on the grounds that are seen through.
struct Dressed {
    solid: Palette,
    on_panel: Palette,
    on_glass: Palette,
}

impl Dressed {
    fn new(solid: Palette) -> Self {
        Self {
            on_panel: solid.on_panel(),
            on_glass: solid.on_glass(),
            solid,
        }
    }
}

static CONTRIBUTED: AtomicPtr<Dressed> = AtomicPtr::new(std::ptr::null_mut());

// Текущий kind для мест без доступа к RootView.theme (тултипы, file_list)
static CURRENT_KIND: AtomicU8 = AtomicU8::new(0);

/// Зафиксировать активный kind (вызывается при каждой смене темы).
pub fn set_current_kind(k: ThemeKind) {
    CURRENT_KIND.store(matches!(k, ThemeKind::Light) as u8, Ordering::Release);
    bump_generation();
}

/// Поколение оформления: растёт при смене темы, палитры расширения и
/// иконочной темы. Кэшируемым панелям это единственный способ узнать, что
/// картинка устарела: палитра и иконки живут в статиках, а не в пропсах, и
/// `ThemeKind` при смене contributed-темы обычно остаётся тем же (dark→dark).
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Отметить, что оформление изменилось.
pub fn bump_generation() {
    GENERATION.fetch_add(1, Ordering::Release);
}

/// Текущее поколение оформления (для пропсов компонентов).
pub fn generation() -> u64 {
    GENERATION.load(Ordering::Acquire)
}

/// Текущий kind — light? (для тем-зависимых теней и т.п.)
pub fn current_is_light() -> bool {
    CURRENT_KIND.load(Ordering::Acquire) == 1
}

fn current_kind() -> ThemeKind {
    if current_is_light() {
        ThemeKind::Light
    } else {
        ThemeKind::Dark
    }
}

/// Активная палитра с учётом contributed — для кода вне RootView.
pub fn current_palette() -> &'static Palette {
    current_kind().palette()
}

/// The same for what lies on the picture of the window.
pub fn current_on_glass() -> &'static Palette {
    current_kind().on_glass()
}

/// Активная contributed-палитра (VS Code-тема расширения) или None.
pub fn contributed() -> Option<&'static Palette> {
    dressed().map(|dressed| &dressed.solid)
}

fn dressed() -> Option<&'static Dressed> {
    let ptr = CONTRIBUTED.load(Ordering::Acquire);
    // Палитры «утекают» намеренно: рендер раздаёт &'static; смена темы редка
    unsafe { ptr.as_ref() }
}

/// Установить/сбросить contributed-палитру (None → базовые DARK/LIGHT).
pub fn set_contributed(p: Option<Palette>) {
    bump_generation();
    let ptr = match p {
        Some(pal) => Box::leak(Box::new(Dressed::new(pal))) as *mut Dressed,
        None => std::ptr::null_mut(),
    };
    CONTRIBUTED.store(ptr, Ordering::Release);
}

impl Palette {
    /// The light end of the theme, including coloured paper and ink.
    pub fn switch_thumb(&self) -> Color {
        if palette::contrast(self.pill, Color::hex(0))
            > palette::contrast(self.pill_ink, Color::hex(0))
        {
            self.pill
        } else {
            self.pill_ink
        }
    }
}
