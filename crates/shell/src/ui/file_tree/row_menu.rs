//! Правый клик по строке дерева: открытие файлового меню.

use crate::ui::activate::Activate;

pub(crate) fn with_menu(
    row: gpui::Stateful<gpui::Div>,
    path: &str,
    is_dir: bool,
    on_menu: &(impl Fn(String, bool, f32, f32) + Clone + 'static),
) -> gpui::Stateful<gpui::Div> {
    row.on_pointer_press(gpui::MouseButton::Right, {
        let cb = on_menu.clone();
        let path = path.to_string();
        move |ev, _, _| {
            cb(
                path.clone(),
                is_dir,
                f32::from(ev.position.x),
                f32::from(ev.position.y),
            );
        }
    })
}
