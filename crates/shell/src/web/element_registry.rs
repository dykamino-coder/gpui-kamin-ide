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
        map.entry(id.to_owned())
            .or_insert_with(|| cx.focus_handle());
    }
}

pub(super) fn focus_handle_of(id: &str) -> Option<gpui::FocusHandle> {
    FOCUS_HANDLES.lock().ok()?.get(id).cloned()
}

pub fn focus_mounted_view(id: &str, window: &mut gpui::Window, cx: &mut gpui::App) {
    if super::visibility::is_visible(id) && super::browsers::exists(id) {
        let handle = FOCUS_HANDLES
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_insert_with(|| cx.focus_handle())
            .clone();
        window.focus(&handle, cx);
        super::focus::focus_view(id);
    }
}

pub(super) fn p_bg() -> gpui::Rgba {
    crate::colors::rgba(kamin_theme::current_palette().editor_bg)
}

type ViewRect = (f32, f32, f32, f32);

static ORIGINS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, ViewRect>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

pub(super) fn remember_origin(id: &str, bounds: &Bounds<Pixels>) {
    if let Ok(mut map) = ORIGINS.lock() {
        map.insert(
            id.to_owned(),
            (
                f32::from(bounds.origin.x),
                f32::from(bounds.origin.y),
                f32::from(bounds.size.width),
                f32::from(bounds.size.height),
            ),
        );
    }
}

pub(crate) fn screen_point(id: &str, vx: i32, vy: i32) -> Option<(i32, i32)> {
    let (ox, oy, _, _) = ORIGINS.lock().ok()?.get(id).copied()?;
    let scale = super::browsers::scale_of(id);
    let cx = ((ox + vx as f32) * scale).round() as i32;
    let cy = ((oy + vy as f32) * scale).round() as i32;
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
    let (_, _, w, h) = ORIGINS.lock().ok()?.get(id).copied()?;
    (w > 1.0 && h > 1.0).then_some((w, h))
}

pub(crate) fn window_point(id: &str, vx: i32, vy: i32) -> Option<(f32, f32)> {
    let (ox, oy, _, _) = ORIGINS.lock().ok()?.get(id).copied()?;
    Some((ox + vx as f32, oy + vy as f32))
}

/// Попал ли клик в вью, которое сейчас на экране. Прямоугольник скрытого вью
/// остаётся в ORIGINS на его старом месте; клик по нашему интерфейсу там не
/// должен считаться кликом по странице (H35).
pub(crate) fn hit_any_view(x: f32, y: f32) -> bool {
    ORIGINS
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
        .any(|(id, (ox, oy, w, h))| x >= *ox && y >= *oy && x < ox + w && y < oy + h && live(id))
}

pub(crate) fn view_point(id: &str, pos: gpui::Point<Pixels>) -> (f32, f32) {
    local(pos, id)
}

pub(super) fn local(pos: gpui::Point<Pixels>, id: &str) -> (f32, f32) {
    let (ox, oy, _, _) = ORIGINS
        .lock()
        .ok()
        .and_then(|m| m.get(id).copied())
        .unwrap_or((0.0, 0.0, 0.0, 0.0));
    (f32::from(pos.x) - ox, f32::from(pos.y) - oy)
}
pub(crate) fn forget(id: &str) {
    FOCUS_HANDLES.lock().unwrap().remove(id);
    ORIGINS.lock().unwrap().remove(id);
    MISMATCH_SINCE.lock().unwrap().remove(id);
}

#[gpui::test]
fn host_audit_h38_dispose_releases_geometry_focus_and_drag(cx: &mut gpui::TestAppContext) {
    let id = "host-audit-disposed-geometry";
    remember_origin(
        id,
        &gpui::Bounds::new(
            gpui::point(gpui::px(0.), gpui::px(0.)),
            gpui::size(gpui::px(10.), gpui::px(20.)),
        ),
    );
    cx.update(|cx| ensure_focus_handles(cx));
    note_mismatch(id);
    assert!(focus_handle_of(id).is_some());
    super::browsers::dispose(id);
    assert!(focus_handle_of(id).is_none());
    assert!(last_size(id).is_none());
    assert!(!MISMATCH_SINCE.lock().unwrap().contains_key(id));
}

#[test]
fn host_audit_h35_a_hidden_view_does_not_catch_clicks_at_its_old_place() {
    let rects = std::collections::HashMap::from([
        ("shown".to_string(), (0.0, 0.0, 100.0, 100.0)),
        ("hidden".to_string(), (200.0, 0.0, 100.0, 100.0)),
    ]);
    let live = |id: &str| id == "shown";
    assert!(hit_live(&rects, 50.0, 50.0, live));
    assert!(!hit_live(&rects, 250.0, 50.0, live));
}
