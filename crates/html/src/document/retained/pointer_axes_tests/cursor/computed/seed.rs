//! Первичная сборка детей снятого body сохраняет собственный контекст курсора.

use super::*;

#[gpui::test]
fn computed_cursor_initial_body_child_editable(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<body><div contenteditable style='user-select:none'>texttext</div>",
        10.,
        10.,
        IBeam,
        true,
    );
}

#[gpui::test]
fn computed_cursor_initial_body_child_editable_descendants(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<body><div contenteditable style='user-select:none'><p><span>texttext</span></p></div>",
        10.,
        10.,
        IBeam,
        true,
    );
}

#[gpui::test]
fn computed_cursor_initial_body_child_button(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<body><button style='user-select:none;padding:0;border:0'><span>texttext</span></button>",
        10.,
        10.,
        Arrow,
        true,
    );
}

#[gpui::test]
fn computed_cursor_initial_body_child_button_keeps_control(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<body><button style='user-select:text;padding:0;border:0'><span>texttext</span></button>",
        10.,
        10.,
        Arrow,
        true,
    );
}
