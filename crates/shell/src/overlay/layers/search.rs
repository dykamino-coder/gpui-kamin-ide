//! Оверлеи поиска: палитра, QuickOpen, Find in Files, символы.

use crate::host_link::ShellEvent;
use crate::root::RootView;

use crate::ui::overlay_cover::OverlayLayer;

// Компонент дизайн-системы: аргументы — его пропсы.
pub(crate) fn add_search(
    mut layer: OverlayLayer,
    r: &RootView,
    p: &'static kamin_theme::Palette,
    tx: &smol::channel::Sender<ShellEvent>,
    vw: f32,
    vh: f32,
    cx: &gpui::App,
) -> OverlayLayer {
    if r.palette_open
        && let Some(input) = r.palette_input.clone()
    {
        let q = input.read(cx).value().to_string();
        let filtered = r.palette_items(cx);
        let active = crate::list_cursor::ListCursor::index(r.sov.palette_active, filtered.len());
        layer = layer.child(crate::ui::command_palette::command_palette(
            &filtered,
            active,
            &r.sov.reveal,
            &q,
            &input,
            vw,
            vh,
            tx,
            p,
        ));
    }
    if r.sov.quickopen_open
        && let Some(input) = r.sov.quickopen_input.clone()
    {
        let query = input.read(cx).value();
        layer = layer.child(crate::ui::quick_open::quick_open(
            &r.sov.quickopen_results,
            r.qo_active_idx(),
            r.sov.qo_gen,
            r.theme == kamin_theme::ThemeKind::Light,
            r.sov.files.says(query.as_ref()),
            &r.sov.reveal,
            &input,
            vw,
            vh,
            tx,
            p,
        ));
    }
    if r.sov.fif_open
        && let Some(input) = r.sov.fif_input.clone()
    {
        layer = layer.child(crate::ui::find_in_files::find_in_files(
            &r.sov.fif_results,
            r.fif_active_idx(),
            r.sov.fif_query_len,
            r.sov.fif_busy,
            r.sov.fif_gen,
            &r.sov.fif_summary,
            &r.sov.reveal,
            &input,
            vw,
            vh,
            tx,
            p,
        ));
    }
    if r.sov.ws_open
        && let Some(input) = r.sov.ws_input.clone()
    {
        layer = layer.child(crate::ui::workspace_symbols::workspace_symbols(
            &r.sov.ws_results,
            r.ws_active_idx(),
            r.theme == kamin_theme::ThemeKind::Light,
            r.sov.ws_query_len,
            &r.sov.reveal,
            &input,
            vw,
            vh,
            tx,
            p,
        ));
    }
    layer
}
