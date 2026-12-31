//! Прогрев страницы без монтажа элемента и без попадания в карту мыши.
use super::{browsers, frames, shared_texture};
use gpui::Window;

pub(crate) use super::occlusion::reveal;

pub(crate) fn dispose(id: &str, owner: &str) {
    browsers::dispose_owner_now(id, owner);
}

pub(crate) fn keyboard_view() -> Option<String> {
    super::focus::owner()
}

pub(crate) fn prepare(id: &str, [w, h]: [f32; 2], window: &Window) -> bool {
    if !super::enabled() || !crate::host::webview_documents::has_html(id) {
        return false;
    }
    super::ensure_html_view(id);
    let scale = window.scale_factor();
    browsers::resize(id, w as i32, h as i32, scale);
    if !matches!(browsers::panel_load(id), super::PanelLoad::Ready) {
        return false;
    }
    let want = ((w * scale).round() as i32, (h * scale).round() as i32);
    let frame = shared_texture::texture_for(id, window, want)
        .map(|t| t.size())
        .or_else(|| {
            frames::get(id).map(|img| {
                let s = img.size(0);
                (s.width.0, s.height.0)
            })
        });
    frame.is_some_and(|(x, y)| (x - want.0).abs() <= 1 && (y - want.1).abs() <= 1)
}
