use super::*;
use gpui::{point, px, size};

#[test]
fn a_new_document_starts_with_the_place_it_has() {
    let area = |x: f32, w: f32| Bounds::new(point(px(x), px(80.)), size(px(w), px(56.)));
    assert_eq!(block("head-test"), "");
    place("head-test", area(300., 700.), area(430.4, 520.));
    assert_eq!(
        block("head-test"),
        "<style>:root{--kamin-head:56px;--kamin-head-left:130px;--kamin-head-right:50px;}</style>"
    );
}

#[test]
fn a_page_goes_on_with_the_wait_of_its_panel() {
    let ago = Instant::now() - std::time::Duration::from_secs(2);
    waits("wait-test", Some(ago));
    let head = block("wait-test");
    assert!(head.starts_with("<script>window.__kaminWaited=2"), "{head}");
    waits("wait-test", None);
    assert_eq!(block("wait-test"), "");
}

#[test]
fn a_press_survives_page_replacement_and_scrolling() {
    switched_writer("pressed", true);
    console("pressed", true);
    console("pressed", false);
    assert!(block("pressed").contains("__kaminWriterSwitch=1"));
    switched_writer("pressed", false);
    assert!(block("pressed").contains("__kaminWriterSwitch=-2"));
    assert!(!block("beside").contains("__kaminWriterSwitch"));
}

#[test]
fn console_is_local_to_a_visible_zen_page() {
    console("zen-test", true);
    assert!(block("zen-test").contains("__kaminZenConsole=true"));
    assert_eq!(block("ordinary-test"), "");
    console("zen-test", false);
    assert_eq!(block("zen-test"), "");
}

#[test]
fn a_page_beyond_the_edge_knows_that_its_console_comes() {
    mode("mode-test", true);
    console("mode-test", false);
    let head = block("mode-test");
    assert!(head.contains("__kaminConsoleMode=true"), "{head}");
    assert!(!head.contains("__kaminZenConsole"), "{head}");
    mode("mode-test", false);
    assert!(block("mode-test").contains("__kaminConsoleMode=false"));
}

#[test]
fn a_folder_with_quotes_stays_one_value() {
    name_folder("name-test", Some("a\"}</style>"));
    assert_eq!(
        block("name-test"),
        "<style>:root{--kamin-head-folder:\"\\20 \\b7 \\20 a\\22 \\7d \\3c \\2f style\\3e \";}</style>"
    );
    name_folder("name-test", None);
    assert_eq!(block("name-test"), "");
}

#[test]
fn a_page_draws_the_colour_of_its_chat_from_its_first_frame_on() {
    let blue = gpui::Rgba {
        r: 0.0,
        g: 0.5,
        b: 1.0,
        a: 0.75,
    };
    tint("tint-test", Some(blue));
    assert_eq!(
        block("tint-test"),
        "<style>:root{--kamin-head-tint:rgb(0 128 255 / 0.75);}</style>"
    );
    tint("tint-test", None);
    assert_eq!(block("tint-test"), "");
}
