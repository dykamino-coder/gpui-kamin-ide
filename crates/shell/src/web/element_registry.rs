//! Владение геометрией и фокусом: все ключи освобождаются вместе с видом.
use gpui::{Bounds, Pixels};
static FOCUS_HANDLES: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, gpui::FocusHandle>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

pub fn ensure_focus_handles(cx: &mut gpui::App) {
    let ids: Vec<String> = ORIGINS
        .lock()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    let mut map = FOCUS_HANDLES.lock().unwrap();
    for id in ids {
        map.entry(id).or_insert_with(|| cx.focus_handle());
    }
}

pub(super) fn focus_handle_of(id: &str) -> Option<gpui::FocusHandle> {
    FOCUS_HANDLES.lock().ok()?.get(id).cloned()
}

/// The page the window gives its keys to.
pub(super) fn view_with_focus(window: &gpui::Window) -> Option<String> {
    let handles = FOCUS_HANDLES.lock().ok()?;
    let mut focused = handles.iter().filter(|(_, it)| it.is_focused(window));
    focused.next().map(|(id, _)| id.clone())
}

/// The page itself, not a button of the window, hears the keys.
pub(crate) fn has_window_focus(id: &str, window: &gpui::Window) -> bool {
    focus_handle_of(id).is_some_and(|handle| handle.is_focused(window))
}

/// Whether the page is there and has the keyboard now.
pub fn focus_mounted_view(id: &str, window: &mut gpui::Window, cx: &mut gpui::App) -> bool {
    let there = super::visibility::is_visible(id) && super::browsers::exists(id);
    if there {
        let handle = FOCUS_HANDLES
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_insert_with(|| cx.focus_handle())
            .clone();
        window.focus(&handle, cx);
        super::focus::focus_view(id);
    }
    there
}

pub(super) fn p_bg() -> gpui::Rgba {
    crate::colors::rgba(kamin_theme::current_palette().editor_bg)
}

/// Где вью на экране и как показанный кадр лёг в эти границы (H37).
///
/// Геометрия и преобразование ввода пишутся одной записью в отрисовке кадра:
/// клик переводится в координаты страницы по тому кадру, который сейчас
/// видит пользователь. Растянутый на новые границы старый кадр (resize, новый
/// ещё не пришёл) — это страница прежнего размера: точка на нём делится на
/// растяжение, иначе нажатие попадало в другой элемент.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ViewRect {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    /// Единиц страницы на логический пиксель окна по осям.
    page_per_px: (f32, f32),
}

impl ViewRect {
    fn new(bounds: &Bounds<Pixels>) -> Self {
        Self {
            x: f32::from(bounds.origin.x),
            y: f32::from(bounds.origin.y),
            w: f32::from(bounds.size.width),
            h: f32::from(bounds.size.height),
            page_per_px: (1.0, 1.0),
        }
    }

    fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h
    }

    /// Точка окна → точка страницы показанного кадра.
    fn to_page(self, x: f32, y: f32) -> (f32, f32) {
        let (sx, sy) = self.page_per_px;
        ((x - self.x) * sx, (y - self.y) * sy)
    }

    /// Точка страницы → точка окна там, где её показывает кадр.
    fn to_window(self, vx: f32, vy: f32) -> (f32, f32) {
        let (sx, sy) = self.page_per_px;
        (self.x + vx / sx, self.y + vy / sy)
    }
}

static ORIGINS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, ViewRect>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// Границы вью в этом кадре; кадр показан один к одному.
pub(super) fn remember_origin(id: &str, bounds: &Bounds<Pixels>) {
    if let Ok(mut map) = ORIGINS.lock() {
        map.insert(id.to_owned(), ViewRect::new(bounds));
    }
}

/// Кадр страницы размером `frame` (логические px) растянут на границы вью.
pub(super) fn remember_stretched(id: &str, frame: (f32, f32)) {
    if let Ok(mut map) = ORIGINS.lock()
        && let Some(rect) = map.get_mut(id)
        && rect.w > 0.0
        && rect.h > 0.0
    {
        rect.page_per_px = (frame.0 / rect.w, frame.1 / rect.h);
    }
}

pub(crate) fn screen_point(id: &str, vx: i32, vy: i32) -> Option<(i32, i32)> {
    let (wx, wy) = window_point(id, vx, vy)?;
    let scale = super::browsers::scale_of(id);
    let cx = (wx * scale).round() as i32;
    let cy = (wy * scale).round() as i32;
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{HWND, POINT};
        use windows::Win32::Graphics::Gdi::ClientToScreen;
        let hwnd = crate::overlay::main_hwnd_isize();
        if hwnd == 0 {
            return Some((cx, cy));
        }
        let mut pt = POINT { x: cx, y: cy };
        let _ = ClientToScreen(HWND(hwnd as *mut _), &mut pt);
        Some((pt.x, pt.y))
    }
    #[cfg(not(windows))]
    Some((cx, cy))
}

pub(super) const STRETCH_AFTER_MS: u128 = 400;

static MISMATCH_SINCE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

pub(super) fn note_mismatch(id: &str) {
    if let Ok(mut m) = MISMATCH_SINCE.lock() {
        m.entry(id.to_owned())
            .or_insert_with(std::time::Instant::now);
    }
}

pub(super) fn clear_mismatch(id: &str) {
    if let Ok(mut m) = MISMATCH_SINCE.lock() {
        m.remove(id);
    }
}

pub(super) fn mismatch_ms(id: &str) -> u128 {
    MISMATCH_SINCE
        .lock()
        .ok()
        .and_then(|m| m.get(id).map(|t| t.elapsed().as_millis()))
        .unwrap_or(0)
}

pub(crate) fn last_size(id: &str) -> Option<(f32, f32)> {
    let ViewRect { w, h, .. } = ORIGINS.lock().ok()?.get(id).copied()?;
    (w > 1.0 && h > 1.0).then_some((w, h))
}

/// Where the page was drawn last: x, y, width and height in the window.
pub(super) fn place(id: &str) -> Option<[f32; 4]> {
    let ViewRect { x, y, w, h, .. } = ORIGINS.lock().ok()?.get(id).copied()?;
    Some([x, y, w, h])
}

pub(crate) fn window_point(id: &str, vx: i32, vy: i32) -> Option<(f32, f32)> {
    let rect = ORIGINS.lock().ok()?.get(id).copied()?;
    Some(rect.to_window(vx as f32, vy as f32))
}

/// Попал ли клик в вью, которое сейчас на экране. Прямоугольник скрытого вью
/// остаётся в ORIGINS на его старом месте; клик по нашему интерфейсу там не
/// должен считаться кликом по странице (H35). Оверлей над вью тоже наш
/// интерфейс: клик по нему страница не получает (`ui::overlay_cover`).
pub(crate) fn hit_any_view(x: f32, y: f32) -> bool {
    !super::occlusion::covered(x, y)
        && ORIGINS
            .lock()
            .is_ok_and(|m| hit_live(&m, x, y, super::visibility::is_awake))
}

fn hit_live(
    rects: &std::collections::HashMap<String, ViewRect>,
    x: f32,
    y: f32,
    live: impl Fn(&str) -> bool,
) -> bool {
    rects
        .iter()
        .any(|(id, rect)| rect.contains(x, y) && live(id))
}

pub(crate) fn view_point(id: &str, pos: gpui::Point<Pixels>) -> (f32, f32) {
    local(pos, id)
}

/// Точка окна → точка страницы по показанному сейчас кадру (H37).
pub(super) fn local(pos: gpui::Point<Pixels>, id: &str) -> (f32, f32) {
    let (x, y) = (f32::from(pos.x), f32::from(pos.y));
    match ORIGINS.lock().ok().and_then(|m| m.get(id).copied()) {
        Some(rect) => rect.to_page(x, y),
        None => (x, y),
    }
}
pub(crate) fn forget(id: &str) {
    FOCUS_HANDLES.lock().unwrap().remove(id);
    ORIGINS.lock().unwrap().remove(id);
    MISMATCH_SINCE.lock().unwrap().remove(id);
}

#[cfg(test)]
#[path = "element_registry_tests.rs"]
mod tests;
