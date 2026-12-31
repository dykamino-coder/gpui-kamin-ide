//! One row of a menu.

use super::menu::{ICON, Menu, ROW_H, ROW_RADIUS};
use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Ground;
use gpui::prelude::*;
use gpui::{AnyElement, App, SharedString, Stateful, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Color;

const GAP: f32 = 11.0;
const FS_SMALL: f32 = 12.2;

enum Face {
    Outline(SharedString),
    Custom(AnyElement),
}

type OnHover = Box<dyn Fn(bool)>;

pub(crate) struct Item {
    menu: Menu,
    id: SharedString,
    label: SharedString,
    icon: Option<Face>,
    note: Option<SharedString>,
    tail: Vec<AnyElement>,
    ground: Option<Ground>,
    red: bool,
    off: bool,
    asleep: bool,
    hover: Option<OnHover>,
}

impl Item {
    pub(super) fn new(menu: Menu, id: SharedString, label: SharedString) -> Self {
        Self {
            menu,
            id,
            label,
            icon: None,
            note: None,
            tail: Vec::new(),
            ground: None,
            red: false,
            off: false,
            asleep: false,
            hover: None,
        }
    }

    /// The hover group of the row.
    pub(crate) fn group(&self) -> SharedString {
        format!("mi-{}", self.id).into()
    }

    /// An outline icon of the interface.
    pub(crate) fn icon(mut self, name: &str) -> Self {
        self.icon = Some(Face::Outline(name.to_owned().into()));
        self
    }

    /// Anything else in the place of the icon.
    pub(crate) fn face(mut self, face: impl IntoElement) -> Self {
        self.icon = Some(Face::Custom(face.into_any_element()));
        self
    }

    /// The row removes something. Comes before `icon`.
    pub(crate) fn red(mut self) -> Self {
        self.red = true;
        self
    }

    /// It cannot be chosen now.
    pub(crate) fn off(mut self, off: bool) -> Self {
        self.off = off;
        self
    }

    /// It stands for something that sleeps.
    pub(crate) fn asleep(mut self, asleep: bool) -> Self {
        self.asleep = asleep;
        self
    }

    /// A few quiet words at the right end.
    pub(crate) fn note(mut self, text: impl Into<SharedString>) -> Self {
        self.note = Some(text.into());
        self
    }

    pub(crate) fn tail(mut self, tail: impl IntoElement) -> Self {
        self.tail.push(tail.into_any_element());
        self
    }

    /// It is the one in force.
    pub(crate) fn checked(self, on: bool) -> Self {
        if !on {
            return self;
        }
        let ink = rgba(self.menu.p.glass.ink);
        self.tail(ui_icon("check", ICON).text_color(ink))
    }

    /// Another ground than the one that goes with the pointer.
    pub(crate) fn ground(mut self, ground: Ground) -> Self {
        self.ground = Some(ground);
        self
    }

    /// It holds a menu of its own.
    pub(crate) fn leads_on(self, open: bool) -> Self {
        let g = &self.menu.p.glass;
        let (quiet, fill) = (rgba(g.ink_3), rgba(g.fill));
        let row = self.tail(ui_icon("chevron-right", 14.0).text_color(quiet));
        if open {
            row.ground(Ground::Chosen(fill))
        } else {
            row
        }
    }

    pub(crate) fn on_hover(mut self, f: impl Fn(bool) + 'static) -> Self {
        self.hover = Some(Box::new(f));
        self
    }

    fn row(self) -> Stateful<gpui::Div> {
        let (group, p) = (self.group(), self.menu.p);
        let g = &p.glass;
        let ink = |c: Color| rgba(c);
        let (quiet, bright) = match (self.red, self.off) {
            (_, true) => (ink(g.ink_2), ink(g.ink_2)),
            (true, _) => (ink(p.accent_red), ink(p.accent_red)),
            _ => (ink(g.ink_2), ink(g.ink)),
        };
        let icon = self.icon.map(|face| match face {
            Face::Outline(name) => ui_icon(&name, ICON)
                .text_color(quiet)
                .when(!self.off, |svg| {
                    svg.group_hover(group.clone(), move |s| s.text_color(bright))
                })
                .into_any_element(),
            Face::Custom(face) => div()
                .flex_shrink_0()
                .size(px(ICON))
                .flex()
                .items_center()
                .justify_center()
                .child(face)
                .into_any_element(),
        });
        let label = div()
            .flex_auto()
            .min_w(px(0.0))
            .truncate()
            .text_color(quiet)
            .follow("name", group.clone(), bright)
            .child(self.label);
        let ground = match (self.off, self.ground) {
            (true, _) => Ground::Own,
            (_, Some(ground)) => ground,
            _ => Ground::Hover(rgba(g.fill)),
        };
        let row = div()
            .id(self.id.clone())
            .group(group)
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(px(GAP))
            .min_h(px(ROW_H))
            .px(px(10.0))
            .rounded(px(ROW_RADIUS))
            .text_size(px(m::FS_LINE))
            .children(icon)
            .child(label)
            .children(self.note.map(|note| {
                div()
                    .flex_shrink_0()
                    .text_size(px(FS_SMALL))
                    .text_color(ink(g.ink_3))
                    .child(note)
            }))
            .children(self.tail)
            .when(self.asleep && !self.off, |row| row.opacity(0.55));
        let row = if self.off {
            row.opacity(m::controls::DISABLED_OPACITY)
                .cursor(gpui::CursorStyle::OperationNotAllowed)
        } else {
            row.cursor_pointer()
        };
        let hover = self.hover;
        (self.menu.strip).cell_with(row, self.id, ground, move |inside| {
            if let Some(hover) = &hover {
                hover(inside);
            }
        })
    }

    /// Acts when the button of the mouse goes down.
    pub(crate) fn press(self, act: impl Fn(&mut Window, &mut App) + 'static) -> AnyElement {
        self.press_with(act, |row| row)
    }

    /// The same with more on the row: a hint, a second button of the mouse.
    pub(crate) fn press_with(
        self,
        act: impl Fn(&mut Window, &mut App) + 'static,
        more: impl FnOnce(Stateful<gpui::Div>) -> Stateful<gpui::Div>,
    ) -> AnyElement {
        if self.off {
            return more(self.row()).into_any_element();
        }
        let (id, accent) = (self.id.clone(), rgba(self.menu.p.accent_primary));
        let row = more(self.row()).on_press(act);
        focusable(row, &id, ROW_RADIUS, accent).into_any_element()
    }

    /// Acts when the button goes up over the row it went down on: a person can
    /// still move away.
    pub(crate) fn click(self, act: impl Fn(&mut Window, &mut App) + 'static) -> AnyElement {
        if self.off {
            return self.row().into_any_element();
        }
        let (id, accent) = (self.id.clone(), rgba(self.menu.p.accent_primary));
        let row = self.row().on_click(move |_, window, cx| {
            cx.stop_propagation();
            act(window, cx);
        });
        focusable(row, &id, ROW_RADIUS, accent).into_any_element()
    }
}
