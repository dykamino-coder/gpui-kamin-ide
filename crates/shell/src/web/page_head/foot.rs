//! The lowest part of a chat that is for writing and answering. The page says
//! how high it is; what the program lays over the page keeps clear of it.

use std::collections::BTreeMap;
use std::sync::Mutex;

static FEET: Mutex<BTreeMap<String, f32>> = Mutex::new(BTreeMap::new());

pub(crate) struct Standing {
    pub(crate) view: String,
    /// x, y, width, height.
    pub(crate) place: [f32; 4],
    pub(crate) foot: f32,
}

pub(crate) fn set(view: &str, height: f64) {
    let height = height.clamp(0.0, 10_000.0) as f32;
    FEET.lock().unwrap().insert(view.to_owned(), height);
}

pub(crate) fn forget(view: &str) {
    FEET.lock().unwrap().remove(view);
}

/// The pages with a foot that are on the screen.
pub(crate) fn on_screen() -> Vec<Standing> {
    let feet = FEET.lock().unwrap().clone();
    let shown = |(view, foot): (String, f32)| {
        let there = crate::web::visibility::is_visible(&view);
        let place = crate::web::element_registry::place(&view).filter(|_| there)?;
        Some(Standing { view, place, foot })
    };
    feet.into_iter().filter_map(shown).collect()
}
