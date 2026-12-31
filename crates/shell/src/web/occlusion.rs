//! Слой поверх вью: где оверлеи (меню, пикеры, поповеры, модалки) закрывают
//! страницу в текущем кадре (H35).
//!
//! Нажатие по оверлею — нажатие по нашему интерфейсу: страница под ним его не
//! получает (это решает hit-test GPUI, `ui::overlay_cover`) и фокус клавиатуры у
//! неё забирается так же, как при клике мимо всех вью. Список закрытых мест
//! пересобирается каждым кадром тем же элементом, что ставит hit-test, —
//! один источник для клика и для фокуса.

use std::sync::Mutex;

/// (x, y, ширина, высота) в логических пикселях окна.
type Rect = (f32, f32, f32, f32);

// Вложенная страница лежит поверх своей подложки. Позднейшие слои
// (например, родной диалог поверх неё) по-прежнему закрывают её.
static PAGE: Mutex<Option<(Rect, usize)>> = Mutex::new(None);
pub(crate) fn reveal(bounds: &gpui::Bounds<gpui::Pixels>) {
    let mut page = PAGE.lock().unwrap();
    let n = COVERS.lock().unwrap().len();
    *page = Some((
        (
            bounds.origin.x.into(),
            bounds.origin.y.into(),
            bounds.size.width.into(),
            bounds.size.height.into(),
        ),
        n,
    ));
}

static COVERS: Mutex<Vec<Rect>> = Mutex::new(Vec::new());

/// Новый кадр слоя оверлеев: прежние места больше не закрыты.
pub(crate) fn begin_frame() {
    *PAGE.lock().unwrap() = None;
    if let Ok(mut covers) = COVERS.lock() {
        covers.clear();
    }
}

/// Оверлей в этом кадре закрывает `bounds`.
pub(crate) fn cover(bounds: &gpui::Bounds<gpui::Pixels>) {
    if let Ok(mut covers) = COVERS.lock() {
        covers.push((
            f32::from(bounds.origin.x),
            f32::from(bounds.origin.y),
            f32::from(bounds.size.width),
            f32::from(bounds.size.height),
        ));
    }
}

/// Закрыта ли точка окна оверлеем.
pub(crate) fn covered(x: f32, y: f32) -> bool {
    let skip = PAGE
        .lock()
        .ok()
        .and_then(|p| *p)
        .filter(|(r, _)| covered_by(&[*r], x, y))
        .map_or(0, |(_, n)| n);
    COVERS
        .lock()
        .is_ok_and(|covers| covered_by(&covers[skip.min(covers.len())..], x, y))
}

fn covered_by(covers: &[Rect], x: f32, y: f32) -> bool {
    covers
        .iter()
        .any(|(cx, cy, w, h)| x >= *cx && y >= *cy && x < cx + w && y < cy + h)
}

#[cfg(test)]
mod tests {
    #[test]
    fn host_audit_h35_a_point_under_an_overlay_card_is_covered() {
        let covers = [(100.0, 50.0, 200.0, 120.0)];
        assert!(super::covered_by(&covers, 150.0, 60.0));
        assert!(!super::covered_by(&covers, 99.0, 60.0));
        assert!(!super::covered_by(&covers, 150.0, 170.0));
    }
}
