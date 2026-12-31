//! Regression checks for the boundary between the main window and DXGI.

use super::*;
use crate::ui::motion::bloom::Bloom;
use gpui_windows::Presentation::{Occluded, Queued};

#[path = "chat_tests.rs"]
mod chat_tests;
#[path = "opening_tests.rs"]
mod lifecycle;

fn install() {
    gpui_windows::observe_presentations(71, submitted);
    LOCAL.replace(Some(Session {
        stamp: Some(5),
        ..Session::default()
    }));
}

fn tools() -> u64 {
    Start::request(Action::Tools, false)
        .unwrap()
        .finish(|_| true);
    LOCAL.with_borrow(|slot| slot.as_ref().unwrap().series.marker("tool-picker").unwrap())
}

#[test]
fn a_quick_restore_does_not_count_even_when_no_frame_was_submitted_while_hidden() {
    install();
    let first = tools();
    visibility(|p| p.hidden = true);
    Start::request(Action::Command, false)
        .unwrap()
        .finish(|_| true);
    visibility(|p| p.hidden = false);
    submitted(Queued(first));
    LOCAL.with_borrow(|slot| {
        let s = slot.as_ref().unwrap();
        assert!(s.series.marker("ov-palette").is_none());
        assert!(s.series.marker("tool-picker").is_none());
        assert!(!s.changed);
    });
    let next = tools();
    visibility(|p| p.asleep = true);
    visibility(|p| p.inactive = true);
    visibility(|p| p.asleep = false);
    submitted(Queued(next));
    Start::request(Action::Tools, false)
        .unwrap()
        .finish(|_| true);
    assert!(report().unwrap().covered);
    visibility(|p| p.inactive = false);
    LOCAL.with_borrow(|slot| {
        assert!(
            slot.as_ref()
                .unwrap()
                .series
                .marker("tool-picker")
                .is_none()
        )
    });
    LOCAL.take();
}

struct Tools;

impl gpui::Render for Tools {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        _: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        use crate::ui::popover::{
            place::{Place, Width},
            sheet::Sheet,
        };
        use gpui::{div, prelude::*, px};
        let p = kamin_theme::ThemeKind::Dark.on_glass();
        div().size_full().child(
            Sheet::new("tool-picker", Place::Centre, Width::Of(180.), p).child(div().size(px(60.))),
        )
    }
}

#[gpui::test]
fn only_the_matching_presentation_is_an_answer_and_reading_the_report_does_not_cancel_it(
    cx: &mut gpui::TestAppContext,
) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    install();
    let old = tools();
    submitted(Occluded);
    let first = report().unwrap();
    assert!(first.covered && first.readings.is_empty());
    submitted(Queued(old));
    let tag = tools();
    refresh();
    let snapshot = report().unwrap();
    assert!(snapshot.readings.is_empty());
    LOCAL.with_borrow_mut(|slot| {
        let s = slot.as_mut().unwrap();
        assert_eq!(s.series.marker("tool-picker"), Some(tag));
    });
    let (_host, visual) = cx.add_window_view(|_, _| Tools);
    visual.simulate_resize(gpui::size(gpui::px(400.), gpui::px(300.)));
    visual.run_until_parked();
    assert!(visual.debug_bounds("shell-popup").is_some());
    submitted(Queued(old));
    submitted(Queued(0));
    assert!(!LOCAL.with_borrow(|s| s.as_ref().unwrap().changed));
    submitted(Queued(tag));
    assert!(LOCAL.with_borrow(|s| s.as_ref().unwrap().changed));
    assert!(Rc::ptr_eq(&snapshot, &report().unwrap()));
    refresh();
    let next = report().unwrap();
    assert_eq!(next.readings.len(), 1);
    assert_eq!(next.readings[0].kind, Action::Tools);
    LOCAL.take();
}

#[test]
fn observing_the_spring_does_not_keep_a_closed_menu_alive() {
    let window = Bloom::new(10.);
    let observer = window.observation();
    assert!(observer.position().is_some());
    drop(window);
    assert!(observer.position().is_none());
}
