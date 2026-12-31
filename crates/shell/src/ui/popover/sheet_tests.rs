//! A sheet takes the size of what it holds and stands where it was asked to.

use super::*;
use crate::ui::popover::placement::Side;
use gpui::{Context, Render, TestAppContext, VisualTestContext};

const WINDOW: [f32; 2] = [800.0, 600.0];

fn beside(anchor: [f32; 4], side: Side, gap: f32) -> Place {
    Place::Beside { anchor, side, gap }
}

#[test]
fn it_begins_where_its_button_begins() {
    let button = [100.0, 40.0, 30.0, 30.0];
    let frame = beside(button, Side::Below, 6.0).frame([240.0, 200.0], WINDOW);
    assert_eq!((frame.origin, frame.size), ([100.0, 76.0], [240.0, 200.0]));
    // At the right edge of the window it moves in, at the lower one it turns over.
    let corner = [760.0, 560.0, 30.0, 30.0];
    let frame = beside(corner, Side::Below, 6.0).frame([240.0, 200.0], WINDOW);
    assert_eq!(frame.origin, [552.0, 354.0]);
}

#[test]
fn a_second_menu_stands_beside_its_row() {
    let row = [100.0, 200.0, 180.0, 34.0];
    let frame = beside(row, Side::Right, 4.0).frame([200.0, 120.0], WINDOW);
    assert_eq!(frame.origin, [284.0, 200.0]);
}

#[test]
fn a_dialog_stands_in_the_middle_and_fits() {
    let frame = Place::Centre.frame([400.0, 200.0], WINDOW);
    assert_eq!(frame.origin, [200.0, 200.0]);
    let frame = Place::Centre.frame([900.0, 900.0], WINDOW);
    assert_eq!((frame.origin, frame.size), ([8.0, 8.0], [784.0, 584.0]));
}

struct Host {
    rows: usize,
}

impl Render for Host {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let rows = (0..self.rows).map(|_| div().flex_shrink_0().h(px(30.0)).w(px(150.0)));
        let list = div()
            .id("rows")
            .min_h(px(0.0))
            .overflow_y_scroll()
            .children(rows);
        let place = beside([20.0, 20.0, 40.0, 30.0], Side::Below, 0.0);
        let p = kamin_theme::ThemeKind::Dark.on_glass();
        let sheet = Sheet::new("test", place, Width::AtLeast(200.0), p).child(list);
        let after = div().debug_selector(|| "after".into()).size(px(10.0));
        div().size_full().flex().child(sheet).child(after)
    }
}

fn bounds(visual: &mut VisualTestContext, name: &'static str) -> [f32; 4] {
    let at = visual.debug_bounds(name).unwrap();
    [at.left(), at.top(), at.size.width, at.size.height].map(f32::from)
}

#[gpui::test]
fn it_is_as_high_as_its_rows_until_the_window_ends(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (host, visual) = cx.add_window_view(|_, _| Host { rows: 3 });
    visual.simulate_resize(size(px(400.0), px(300.0)));
    visual.run_until_parked();
    assert_eq!(bounds(visual, "shell-popup"), [20.0, 50.0, 200.0, 90.0]);
    assert_eq!(
        bounds(visual, "after")[..2],
        [0.0, 0.0],
        "it takes no place"
    );
    host.update(visual, |host, cx| {
        host.rows = 40;
        cx.notify();
    });
    visual.run_until_parked();
    assert_eq!(bounds(visual, "shell-popup"), [20.0, 50.0, 200.0, 242.0]);
}

struct Question {
    /// How many letters its text has.
    letters: usize,
}

impl Render for Question {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let p = kamin_theme::ThemeKind::Dark.on_glass();
        let text = "word ".repeat(self.letters / 5);
        let column = div()
            .flex()
            .flex_col()
            .p(px(20.0))
            .child(div().debug_selector(|| "text".into()).child(text))
            .child(div().debug_selector(|| "answers".into()).h(px(30.0)));
        Sheet::new("test", Place::Centre, Width::Between(340.0, 460.0), p).child(column)
    }
}

#[gpui::test]
fn a_question_ends_right_under_its_answers(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (question, visual) = cx.add_window_view(|_, _| Question { letters: 5 });
    visual.simulate_resize(size(px(800.0), px(600.0)));
    // One line, one line wider than the least width, three lines.
    for (letters, lines) in [(20, 1.0), (45, 1.0), (105, 3.0)] {
        question.update(visual, |question, cx| {
            question.letters = letters;
            cx.notify();
        });
        visual.run_until_parked();
        let [_, _, width, height] = bounds(visual, "shell-popup");
        assert!((340.0..=460.0).contains(&width), "{letters} letters");
        assert_eq!(
            height,
            20.0 * lines + 30.0 + 2.0 * 20.0,
            "{letters} letters"
        );
        assert_eq!(bounds(visual, "answers")[3], 30.0, "{letters} letters");
    }
}
