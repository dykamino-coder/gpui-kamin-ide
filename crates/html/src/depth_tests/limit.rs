//! Reflow и построение боксов имеют разные пределы; исходный DOM не режется.

use super::*;
use crate::document::{RevisionStatus, TraversalKind};

fn draw(document: &Document) {
    let mut cx = gpui::TestAppContext::single();
    let boxes = document.render(&options());
    cx.add_empty_window().draw(
        gpui::point(gpui::px(0.), gpui::px(0.)),
        gpui::size(gpui::px(100.), gpui::px(100.)),
        |_, _| {
            FrameProbe(
                gpui::div().children(boxes).into_any_element(),
                "paint".into(),
            )
        },
    );
}

fn source_text(document: &Document) -> String {
    crate::dom::source_walk::descendants(&document.source_dom(), true)
        .filter_map(|node| {
            if let markup5ever_rcdom::NodeData::Text { contents } = &node.data {
                Some(contents.borrow().to_string())
            } else {
                None
            }
        })
        .collect()
}

#[test]
fn reflow_reports_its_limit_after_building_the_deeper_boxes() {
    regression::on_eight_mib(|| {
        let document = Document::builder(&(markup(1500) + "<p>tail</p>"), "")
            .build()
            .unwrap();
        assert_eq!(document.report().status, RevisionStatus::Complete);
        draw(&document);
        let report = document.report();
        assert_eq!(report.status, RevisionStatus::Degraded);
        let limit = report.degradation.unwrap();
        assert_eq!(limit.traversal, TraversalKind::Layout);
        assert_eq!(limit.limit, 1026);
        assert_eq!(limit.attempted, 1027);
        assert_eq!(source_text(&document), "leaftail");
        let mut text = String::new();
        crate::dom::text_content::gather_text(document.nodes(), &mut text);
        assert_eq!(text, "leaftail");
    });
}

#[test]
fn layout_limit_is_delivered_at_the_frame_boundary_once_per_key() {
    regression::on_eight_mib(|| {
        let document = Document::builder(&markup(1500), "").build().unwrap();
        assert!(document.take_diagnostics().is_empty());
        draw(&document);
        let batch = document.take_diagnostics();
        let [record] = batch.records.as_slice() else {
            panic!("{:?}", batch.records)
        };
        assert_eq!(
            record.phase,
            crate::diagnostics::Phase::Traversal(TraversalKind::Layout)
        );
        draw(&document);
        assert!(document.take_diagnostics().is_empty());
        let repeated = document.diagnostics().records[0].occurrences;
        assert!(repeated > record.occurrences);
    });
}

#[test]
#[cfg_attr(
    kamin_unoptimized,
    ignore = "unoptimized float painting exceeds the fixed stack; covered by optimized CI"
)]
fn beyond_box_limit_paints_the_remainder_and_keeps_the_whole_dom() {
    regression::on_eight_mib(|| {
        for source in [
            markup(4096),
            format!(
                "{}leaf{}",
                "<div style='float:left'>".repeat(2053),
                "</div>".repeat(2053)
            ),
        ] {
            let document = Document::builder(&(source + "<p>tail</p>"), "")
                .build()
                .unwrap();
            let before = document.report().degradation.unwrap();
            assert_eq!(before.traversal, TraversalKind::BoxBuild);
            assert_eq!(before.limit, 2052);
            draw(&document);
            assert_eq!(document.report().degradation, Some(before));
            assert_eq!(source_text(&document), "leaftail");
            let mut text = String::new();
            crate::dom::text_content::gather_text(document.nodes(), &mut text);
            assert_eq!(text, "tail");
        }
    });
}

/// Запас стека рекурсии Taffy: вложенные float до предела построения боксов
/// укладываются в 7,5 МиБ. До выноса тяжёлых нерекурсивных частей из кадров
/// Taffy этот сценарий занимал ~7,9 МиБ и переполнял такой поток.
#[test]
#[cfg_attr(
    kamin_unoptimized,
    ignore = "unoptimized float painting exceeds the fixed stack; covered by optimized CI"
)]
fn nested_floats_up_to_box_limit_lay_out_on_seven_and_a_half_mib() {
    regression::on_stack(15 * 512 * 1024, || {
        let source = format!(
            "{}leaf{}<p>tail</p>",
            "<div style='float:left'>".repeat(2053),
            "</div>".repeat(2053)
        );
        let document = Document::builder(&source, "").build().unwrap();
        let before = document.report().degradation.unwrap();
        assert_eq!(before.traversal, TraversalKind::BoxBuild);
        draw(&document);
        assert_eq!(document.report().degradation, Some(before));
    });
}

/// Stack guard of the paint recursion: deep markup to the box build limit
/// paints on 4.5 MiB, a fifth above what it needs in the optimized CI
/// profile (3.8 MiB, measured by bisecting the thread's stack). A large
/// value inlined into a per-box paint frame grows every level: inlined
/// draining of the CSS paint collector once took this scenario to 8.1 MiB
/// (8.1 KiB per level instead of 3 KiB), which this test reports at once.
#[test]
#[cfg_attr(
    kamin_unoptimized,
    ignore = "unoptimized painting exceeds the fixed stack; covered by optimized CI"
)]
fn deep_markup_up_to_box_limit_paints_on_four_and_a_half_mib() {
    regression::on_stack(9 * 512 * 1024, || {
        let document = Document::builder(&(markup(4096) + "<p>tail</p>"), "")
            .build()
            .unwrap();
        draw(&document);
        assert!(document.report().degradation.is_some());
    });
}
