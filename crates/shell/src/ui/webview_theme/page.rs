//! The colours of the program for the pages of extensions that are drawn in its
//! style (`extensions/claude-bridge/webview/src/theme/dark-theme.css`): the
//! `--vscode-*` names have no word for a raised surface, a line or the contrast
//! row, so the palette goes under names of its own.

use kamin_theme::{Color, Palette};

use super::{hx, ra};

/// What lies under a page: the panel is seen through it. One level of white
/// tells a page with nothing in it from a frame that was lost on its way
/// (`web/blank_probe.rs`).
pub(super) const GROUND: &str = "rgb(255 255 255/.004)";

/// `--kamin-<name>` and its colour. A page has no ground of its own, so what is
/// raised in it is a veil, as in the panels; `pop` is for what lies over others.
fn page_colours(p: &Palette) -> Vec<(String, String)> {
    let veils = p.on_panel();
    let named: [(&str, Color); 32] = [
        ("sheet", p.bg_primary),
        ("sheet-2", p.bg_sidebar),
        ("raise", veils.raise),
        ("raise-2", veils.bg_surface),
        ("pop", p.raise),
        ("overlay", p.bg_overlay),
        ("line", p.line),
        ("ring", p.ring),
        ("ink", p.text_primary),
        ("ink-2", p.text_secondary),
        ("ink-3", p.text_muted),
        ("ink-off", p.text_disabled),
        ("pill", p.pill),
        ("pill-ink", p.pill_ink),
        ("pill-ink-2", p.pill_ink_2),
        ("switch-thumb", p.switch_thumb()),
        ("switch-off", p.glass.off),
        ("accent", p.accent_primary),
        ("accent-action", p.accent_action),
        ("accent-action-hover", p.accent_action_hover),
        ("accent-action-fg", p.accent_action_fg),
        ("blue", p.accent_blue),
        ("sapphire", p.accent_sapphire),
        ("red", p.accent_red),
        ("maroon", p.accent_maroon),
        ("green", p.accent_green),
        ("yellow", p.accent_yellow),
        ("pink", p.accent_pink),
        ("purple", p.accent_purple),
        ("orange", p.accent_orange),
        ("teal", p.accent_teal),
        ("editor-ink", p.editor_fg),
    ];
    named
        .iter()
        .map(|(name, colour)| (format!("--kamin-{name}"), ra(*colour, colour.a)))
        .collect()
}

/// The same with what is no colour of the drawn pages: menus and the ground.
pub(super) fn vars(p: &Palette) -> Vec<(String, String)> {
    let mut vars = page_colours(p);
    // Поверхность нативных меню shell (`ui/context_menu.rs`, оверлей-меню):
    // bg_surface + рамка text_primary@0.06. Отдельные имена вне `--vscode-*`,
    // чтобы raw-проброс contributed-темы (`menu.*`) не развёл поповеры вебвью
    // с нативным меню, и чтобы не менять `--bg-surface` прочих потребителей.
    vars.push(("--kamin-menu-background".into(), hx(p.bg_surface)));
    vars.push(("--kamin-menu-border".into(), ra(p.text_primary, 0.06)));
    // The panel is the ground of our pages (`webview/src/theme/variables.css`).
    vars.push(("--kamin-page-ground".into(), "transparent".into()));
    vars
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both sides name the same colours: a name the page does not ask for, or
    /// asks for in vain, leaves it in the colours of the built-in theme.
    #[test]
    fn the_pages_ask_for_every_colour_they_are_given() {
        let page = include_str!(
            "../../../../../extensions/claude-bridge/webview/src/theme/dark-theme.css"
        );
        let given: Vec<_> = page_colours(&kamin_theme::DARK)
            .into_iter()
            .map(|(name, _)| format!("var({name},"))
            .collect();
        for name in &given {
            assert!(page.contains(name.as_str()), "{name}");
        }
        assert_eq!(page.matches("var(--kamin-").count(), given.len());
    }
}
