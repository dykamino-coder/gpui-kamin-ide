//! Регрессии границ прогонов и инвалидирования модели ревизии.
use super::*;
use crate::text::paragraph::{Align, Wrap};
use gpui::{TextRun, px};

#[test]
fn edge_containment_extrema_match_every_original_span() {
    let mut p = Paragraph::new(
        "abcdefghij".into(),
        [0, 2, 3, 0, 5]
            .into_iter()
            .map(|len| TextRun {
                len,
                ..Default::default()
            })
            .collect(),
        px(16.),
        px(20.),
        Align::Left,
        Wrap::default(),
    );
    p.edge_spans = vec![
        (0..10, true, 20.),
        (2..5, false, 30.),
        (1..9, true, 40.),
        (0..2, false, 10.),
        (2..2, true, 50.),
    ];
    let prepared = p.prepared();
    for (i, run) in p.runs.iter().enumerate() {
        let end = prepared.run_ends[i];
        let start = end - run.len;
        let expected = p
            .edge_spans
            .iter()
            .filter(|(r, _, _)| r.start <= start && r.end >= end)
            .map(|(r, _, _)| (r.start, r.end))
            .reduce(|a, b| (a.0.max(b.0), a.1.min(b.1)));
        assert_eq!(prepared.run_edges[i], expected);
    }
    let key = p.measure_key();
    let p = p.word_spacing(px(2.));
    assert_ne!(p.measure_key(), key);
    assert!(p.prepared().words.first(0).is_none());
}

#[test]
fn frame_storage_of_paragraph_and_prepared_indexes_stays_bounded() {
    // Абзацы и их индексы живут до конца кадра в каждой сборке ячейки и
    // щупа: рост этих размеров умножается на число абзацев страницы.
    assert!(size_of::<Prepared>() <= 512);
    assert!(size_of::<Paragraph>() <= 1600, "{}", size_of::<Paragraph>());
}

#[test]
fn decoration_refresh_keeps_metric_and_bidi_preparation() {
    let mut p = Paragraph::new(
        "abcdefghij".into(),
        vec![TextRun {
            len: 10,
            ..Default::default()
        }],
        px(16.),
        px(20.),
        Align::Left,
        Wrap::default(),
    );
    p.resolved_visual(&(0..10), false);
    let before = p.prepared() as *const Prepared;
    let bidi = p.prepared().bidi.get().unwrap().as_ref() as *const ResolvedBidi;
    p.prepared()
        .stops
        .set(vec![4, 10].into_boxed_slice())
        .unwrap();
    p.prepared().measure_key.set(37).unwrap();
    p.prepared().split_key.set(41).unwrap();
    p.justification();
    let opportunities = p.justification() as *const justification::Opportunities;
    for _ in 0..100 {
        p.refresh_prepared_decorations();
        assert_eq!(p.prepared() as *const Prepared, before);
        assert_eq!(
            p.prepared().bidi.get().unwrap().as_ref() as *const ResolvedBidi,
            bidi
        );
        assert_eq!(p.prepared().stops.get().unwrap().as_ref(), &[4, 10]);
        assert_eq!(p.prepared().measure_key.get(), Some(&37));
        assert_eq!(p.prepared().split_key.get(), Some(&41));
        assert_eq!(
            p.justification() as *const justification::Opportunities,
            opportunities
        );
    }
}
