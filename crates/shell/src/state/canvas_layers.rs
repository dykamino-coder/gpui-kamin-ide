//! Under the whole window: following the brightness of the system, and the
//! picture.

use crate::root::system_theme;
use crate::state::model::RootView;
use gpui::Context;
use gpui::prelude::*;
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn with_canvas_layers<E>(
        &mut self,
        root: E,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> E
    where
        E: gpui::ParentElement,
    {
        if self.style.choice == "system" {
            let now = system_theme(cx);
            if now != self.style.hours {
                self.wear_for(now, cx);
            }
        }
        root.child(
            // Icons go into the atlas in the first frames, under the picture:
            // what was put there later was overwritten by the pages.
            gpui::canvas(
                |_, _, _| {},
                |_, (), window, _| crate::icon_raster::warm_all(window),
            )
            .absolute()
            .inset_0(),
        )
        .child(crate::backdrop::layer(p))
    }
}
