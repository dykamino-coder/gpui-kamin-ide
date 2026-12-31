//! Место окна: монитор, положение, размер — между запусками.

use gpui::{App, Bounds, DisplayId, Pixels, Window, WindowBounds, point, px, size};
use kamin_metrics as m;
use serde_json::{Value, json};
use std::cell::RefCell;

const KEY: &str = "windowBounds";

/// Монитор, каким его видит выбор места.
struct Screen {
    id: DisplayId,
    /// Не зависит от порядка подключения, в отличие от `id`.
    uuid: Option<String>,
    bounds: Bounds<Pixels>,
}

/// Где открыть окно: как закрыли, а если тот монитор отключён — по центру
/// основного в прежнем размере.
pub(crate) fn restore(cx: &App) -> (WindowBounds, Option<DisplayId>) {
    choose(
        &crate::layout_store::load_raw_key(KEY).unwrap_or_default(),
        &cx.displays(),
        cx.primary_display().map(|display| display.visible_bounds()),
    )
}

pub(crate) fn choose(
    saved: &Value,
    displays: &[std::rc::Rc<dyn gpui::PlatformDisplay>],
    work: Option<Bounds<Pixels>>,
) -> (WindowBounds, Option<DisplayId>) {
    let screens: Vec<Screen> = displays
        .iter()
        .map(|display| Screen {
            id: display.id(),
            uuid: display.uuid().ok().map(|uuid| uuid.to_string()),
            bounds: display.bounds(),
        })
        .collect();
    let bounds = parse(saved);
    let screen = bounds.and_then(|bounds| screen_for(saved, bounds, &screens));
    let bounds = if let (Some(bounds), Some(_)) = (bounds, screen) {
        bounds
    } else {
        let size = bounds
            .map(|b| b.size)
            .unwrap_or_else(|| size(px(m::WINDOW_DEFAULT_WIDTH), px(m::WINDOW_DEFAULT_HEIGHT)));
        match work {
            Some(work) => Bounds::centered_at(work.center(), size.min(&work.size)),
            None => Bounds::new(point(px(0.), px(0.)), size),
        }
    };
    let maximized = saved.get("maximized").and_then(Value::as_bool) == Some(true);
    let bounds = if maximized {
        WindowBounds::Maximized(bounds)
    } else {
        WindowBounds::Windowed(bounds)
    };
    (bounds, screen)
}

fn parse(saved: &Value) -> Option<Bounds<Pixels>> {
    let field = |key: &str| Some(saved.get(key)?.as_f64()? as f32);
    let (x, y, w, h) = (field("x")?, field("y")?, field("w")?, field("h")?);
    (w >= m::WINDOW_MIN_WIDTH && h >= m::WINDOW_MIN_HEIGHT).then(|| Bounds {
        origin: point(px(x), px(y)),
        size: size(px(w), px(h)),
    })
}

/// Монитор записанного окна. Координаты логические, у мониторов с разным
/// масштабом они пересекаются — поэтому сначала имя монитора, потом место.
fn screen_for(saved: &Value, bounds: Bounds<Pixels>, screens: &[Screen]) -> Option<DisplayId> {
    let name = saved.get("display").and_then(Value::as_str);
    let on = |screen: &&Screen| screen.bounds.contains(&bounds.center());
    screens
        .iter()
        .filter(|screen| name.is_some() && screen.uuid.as_deref() == name)
        .find(on)
        .or_else(|| screens.iter().find(on))
        .map(|screen| screen.id)
}

thread_local! {
    static LAST: RefCell<Option<Value>> = const { RefCell::new(None) };
}

/// Окно сдвинули, растянули или развернули. Запись собирает сам писатель
/// раскладки, поэтому перетаскивание не пишет на диск на каждый шаг.
pub(crate) fn remember(window: &Window, cx: &App) {
    let (bounds, maximized) = match window.window_bounds() {
        WindowBounds::Maximized(bounds) | WindowBounds::Fullscreen(bounds) => (bounds, true),
        WindowBounds::Windowed(bounds) => (bounds, false),
    };
    let display = window
        .display(cx)
        .and_then(|display| display.uuid().ok())
        .map(|uuid| uuid.to_string());
    let place = json!({
        "x": f32::from(bounds.origin.x),
        "y": f32::from(bounds.origin.y),
        "w": f32::from(bounds.size.width),
        "h": f32::from(bounds.size.height),
        "maximized": maximized,
        "display": display,
    });
    let changed = LAST.with_borrow_mut(|last| last.replace(place.clone()).as_ref() != Some(&place));
    if changed && parse(&place).is_some() {
        crate::layout_store::save_patch(json!({ KEY: place }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(id: u64, uuid: &str, x: f32, w: f32) -> Screen {
        Screen {
            id: DisplayId::new(id),
            uuid: Some(uuid.into()),
            bounds: Bounds {
                origin: point(px(x), px(0.)),
                size: size(px(w), px(1080.)),
            },
        }
    }

    fn place(x: f32, display: Option<&str>) -> (Value, Bounds<Pixels>) {
        let saved = json!({"x": x, "y": 100., "w": 1000., "h": 700., "display": display});
        let bounds = parse(&saved).unwrap();
        (saved, bounds)
    }

    #[test]
    fn a_window_returns_to_its_monitor() {
        let screens = [screen(1, "a", 0., 1920.), screen(2, "b", 1920., 1920.)];
        let (saved, bounds) = place(2200., Some("b"));
        assert_eq!(
            screen_for(&saved, bounds, &screens),
            Some(DisplayId::new(2))
        );
        // Запись старой версии: монитора в ней нет.
        let (saved, bounds) = place(2200., None);
        assert_eq!(
            screen_for(&saved, bounds, &screens),
            Some(DisplayId::new(2))
        );
    }

    #[test]
    fn overlapping_logical_coordinates_are_settled_by_the_monitor() {
        // Второй монитор с масштабом 150 %: его логический левый край — 1280.
        let screens = [screen(1, "a", 0., 1920.), screen(2, "b", 1280., 1707.)];
        let (saved, bounds) = place(1300., Some("b"));
        assert_eq!(
            screen_for(&saved, bounds, &screens),
            Some(DisplayId::new(2))
        );
    }

    #[test]
    fn a_lost_display_keeps_the_restore_size_and_maximized_state() {
        let work = Bounds::new(point(px(0.), px(20.)), size(px(1600.), px(940.)));
        let saved = json!({
            "x": -2100, "y": 50, "w": 1000, "h": 700, "maximized": true,
            "device": [100, 100, 900, 600]
        });
        let (bounds, screen) = choose(&saved, &[], Some(work));
        assert_eq!(screen, None);
        assert!(matches!(bounds, WindowBounds::Maximized(_)));
        let bounds = bounds.get_bounds();
        assert_eq!(bounds.size, size(px(1000.), px(700.)));
        assert_eq!(bounds.center(), work.center());
    }

    #[test]
    fn no_position_uses_the_available_work_area() {
        let work = Bounds::new(point(px(40.), px(0.)), size(px(1100.), px(760.)));
        let (bounds, _) = choose(&Value::Null, &[], Some(work));
        assert!(matches!(bounds, WindowBounds::Windowed(_)));
        assert_eq!(bounds.get_bounds(), work);
    }

    #[test]
    fn a_missing_monitor_and_a_broken_record_are_not_restored() {
        let screens = [screen(1, "a", 0., 1920.)];
        let (saved, bounds) = place(2200., Some("b"));
        assert_eq!(screen_for(&saved, bounds, &screens), None);
        assert!(parse(&json!({"x": 0, "y": 0, "w": 10, "h": 10})).is_none());
        assert!(parse(&json!({"x": 0})).is_none());
    }
}
