//! A font change invalidates both a still frame and a scrolled one.

use super::box_repaint_tests::frames;
use super::painted_rects::current_rects;
use super::tests::{View, frame, open_document, open_without_step};
use crate::Document;
use crate::font_facts::{
    FontFactsError, FontFactsProvider, FontMetric, FontMetricFacts, FontRegistrySnapshot,
    FontRequest, NormalLineFacts,
};
use gpui::{Entity, TestAppContext, VisualTestContext};
use std::cell::Cell;
use std::rc::Rc;

struct Facts(Cell<f32>);

impl FontFactsProvider for Facts {
    fn metrics(
        &self,
        request: FontRequest<'_>,
        _: &FontRegistrySnapshot,
    ) -> Result<FontMetricFacts, FontFactsError> {
        let height = request.size_px * self.0.get();
        Ok(FontMetricFacts {
            x_height: Some(FontMetric::backend_resolved(height)),
            ..Default::default()
        })
    }

    fn normal_line(
        &self,
        request: FontRequest<'_>,
        _: &FontRegistrySnapshot,
    ) -> Result<NormalLineFacts, FontFactsError> {
        // Keep the line height fixed as the x-height changes.
        let em = FontMetric::backend_resolved(request.size_px);
        Ok(NormalLineFacts {
            height: Some(em),
            ..Default::default()
        })
    }
}

fn install(doc: &Document, height: f32) -> Rc<Facts> {
    let facts = Rc::new(Facts(Cell::new(height)));
    doc.state.values.install_font_facts(Some(facts.clone()));
    facts
}

const STILL: &str = "<!doctype html><style>body{margin:0}</style>\
    <main><div style='font-size:20px;height:10ex;background:red'></div></main>";

fn red_height(cx: &mut VisualTestContext) -> f32 {
    let red = current_rects(cx, 0xff0000);
    assert_eq!(red.len(), 1, "{red:?}");
    red[0][3]
}

#[gpui::test]
fn changed_x_height_replaces_a_still_frame(cx: &mut TestAppContext) {
    let doc = Document::builder(STILL, "").build().unwrap();
    install(&doc, 0.4);
    let (view, cx) = open_document(cx, doc);
    frame(cx);
    assert_eq!(red_height(cx), 80.);
    let (built, replayed) = frames(&view, cx);
    frame(cx);
    assert_eq!(frames(&view, cx), (built, replayed + 1));
    cx.update(|_, cx| install(&view.read(cx).doc, 0.8));
    frame(cx);
    assert_eq!(red_height(cx), 160.);
    assert_eq!(frames(&view, cx), (built + 1, replayed + 1));
    frame(cx);
    assert_eq!(frames(&view, cx), (built + 1, replayed + 2));
}

#[gpui::test]
fn registry_change_alone_replaces_a_frame_without_a_document_step(cx: &mut TestAppContext) {
    let (view, cx) = open_without_step(cx, STILL);
    let facts = cx.update(|_, cx| install(&view.read(cx).doc, 0.4));
    frame(cx);
    frame(cx);
    assert_eq!(red_height(cx), 80.);
    facts.0.set(0.8);
    cx.update(|_, cx| view.read(cx).doc.state.values.font_registry_changed());
    frame(cx);
    assert_eq!(red_height(cx), 160.);
}

fn extent(view: &Entity<View>, cx: &mut VisualTestContext) -> f32 {
    cx.update(|_, cx| view.read(cx).doc.root_scroll_max().unwrap().1)
}

#[gpui::test]
fn changed_x_height_and_a_far_jump_use_the_new_geometry_together(cx: &mut TestAppContext) {
    let html = "<!doctype html><style>body{margin:0}</style><main>\
        <div style='height:10000px;background:gray'></div>\
        <div style='font-size:20px;height:1500ex;background:red'></div>\
        <div style='height:40000px;background:blue'></div></main>";
    let doc = Document::builder(html, "").build_root_scroller().unwrap();
    install(&doc, 0.4);
    let (view, cx) = open_document(cx, doc);
    frame(cx);
    frame(cx);
    assert_eq!(extent(&view, cx), 61700.);
    cx.update(|_, cx| {
        let doc = &view.read(cx).doc;
        install(doc, 0.8);
        doc.set_root_scroll_offset((0., 32000.));
    });
    frame(cx);
    assert_eq!(extent(&view, cx), 73700.);
    assert_eq!(
        cx.update(|_, cx| view.read(cx).doc.root_scroll_offset()),
        Some((0., 32000.))
    );
    let red = current_rects(cx, 0xff0000);
    assert!(
        red.iter().any(|r| r[1] <= 0. && r[1] + r[3] >= 300.),
        "the visible strip must be red on the very first draw: {red:?}"
    );
}
