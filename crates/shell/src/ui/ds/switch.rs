//! A switch can sit at the end of a preference or a menu item. The full
//! row is its hit target and the knob reacts to a press anywhere on it.

use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::knob;
use crate::ui::popover::item::Item;
use gpui::{AnyElement, App, Div, MouseButton, Stateful, Window, prelude::*};
use kamin_metrics as m;
use kamin_theme::Palette;

#[derive(Clone, Copy)]
pub(crate) struct Switch {
    pub(crate) id: &'static str,
    pub(crate) on: bool,
    pub(crate) disabled: bool,
}

impl Switch {
    fn feedback(self, row: Stateful<Div>) -> Stateful<Div> {
        row.when(!self.disabled, |row| {
            row.capture_any_mouse_down(move |event, _, cx| {
                if event.button == MouseButton::Left {
                    knob::press(&self.id.into(), cx);
                }
            })
        })
    }

    pub(crate) fn setting(
        self,
        row: Div,
        p: &Palette,
        toggle: impl Fn(&mut Window, &mut App) + 'static,
    ) -> AnyElement {
        let row = row
            .id(self.id)
            .child(knob::knob(self.id, self.on, self.disabled, p));
        if self.disabled {
            return row
                .cursor(gpui::CursorStyle::OperationNotAllowed)
                .into_any_element();
        }
        self.feedback(row)
            .cursor_pointer()
            .focus_ring(self.id, m::RADIUS_SM, rgba(p.accent_primary))
            .on_press(toggle)
            .into_any_element()
    }

    pub(crate) fn menu(
        self,
        item: Item,
        p: &Palette,
        toggle: impl Fn(&mut Window, &mut App) + 'static,
    ) -> AnyElement {
        item.off(self.disabled)
            .tail(knob::knob(self.id, self.on, self.disabled, p))
            .press_with(toggle, |row| self.feedback(row))
    }
}
