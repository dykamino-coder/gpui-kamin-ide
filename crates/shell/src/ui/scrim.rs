//! What dims the program behind a dialog or a search.

/// The colour of the veil; a sheet lays it over the window (`Sheet::veil`).
pub(crate) fn veil() -> gpui::Rgba {
    if kamin_theme::current_is_light() {
        gpui::rgba(0x2828_3233)
    } else {
        gpui::rgba(0x0606_086b)
    }
}
