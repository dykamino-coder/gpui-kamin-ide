//! `@keyframes` effects running from load, without a pointer.

use super::*;

/// A page whose `@keyframes` `css` runs from load, without a pointer: the
/// window's samples after `ms` and `ms + 250` ms, and whether the document
/// built between them (it must replay).
fn from_load(
    cx: &mut TestAppContext,
    css: &str,
    sample: fn(&mut VisualTestContext) -> Vec<f32>,
) -> (Vec<f32>, Vec<f32>, bool) {
    let page = format!("{BOX}{css}</style><div class=b></div>");
    let (view, cx) = open_document(cx, Document::builder(&page, "").build().unwrap());
    frame(cx);
    frame(cx);
    wait(100);
    frame(cx);
    let (early, built) = (sample(cx), frames(&view, cx).0);
    wait(250);
    frame(cx);
    (early, sample(cx), frames(&view, cx).0 != built)
}

/// A `transform` animation running from load composites one group whose
/// matrix moves with time, and the document replays (spinners, loaders).
#[gpui::test]
#[ignore = "pending: an @keyframes animation running from load starts no frame, on main too (no frame, no CPU in the bench idle window); its own task"]
fn a_transform_animation_from_load_composites_and_moves(cx: &mut TestAppContext) {
    let css = "@keyframes t{to{transform:translateX(100px)}}.b{animation:t 10s linear infinite}";
    let maps = |cx: &mut VisualTestContext| live_maps(cx).iter().map(|m| m[2]).collect();
    let (early, late, built) = from_load(cx, css, maps);
    assert_eq!(
        (early.len(), late.len()),
        (1, 1),
        "one composite: {early:?} {late:?}"
    );
    assert!(
        late[0] < early[0],
        "the matrix moves with time: {early:?} -> {late:?}"
    );
    assert!(!built, "the document replays");
}

/// An `opacity` animation running from load composites one group whose
/// opacity changes with time, and the document replays.
#[gpui::test]
#[ignore = "pending: an @keyframes animation running from load starts no frame, on main too (no frame, no CPU in the bench idle window); its own task"]
fn an_opacity_animation_from_load_composites_and_fades(cx: &mut TestAppContext) {
    let css = "@keyframes o{to{opacity:0}}.b{animation:o 10s linear infinite}";
    let alpha = |cx: &mut VisualTestContext| cx.update(|window, _| window.painted_live_opacities());
    let (early, late, built) = from_load(cx, css, alpha);
    assert_eq!(
        (early.len(), late.len()),
        (1, 1),
        "one composite: {early:?} {late:?}"
    );
    assert!(
        late[0] < early[0],
        "the opacity changes with time: {early:?} -> {late:?}"
    );
    assert!(!built, "the document replays");
}
/// Control: a `width` animation from load is not composited; it runs on the
/// rebuild path, so its box grows with time.
#[gpui::test]
#[ignore = "pending: an @keyframes animation running from load starts no frame, on main too (no frame, no CPU in the bench idle window); its own task"]
fn a_width_animation_from_load_runs(cx: &mut TestAppContext) {
    let page = format!(
        "{BOX}@keyframes w{{to{{width:200px}}}}.b{{animation:w 10s linear infinite}}</style><div class=b></div>"
    );
    let (view, cx) = open_document(cx, Document::builder(&page, "").build().unwrap());
    frame(cx);
    frame(cx);
    wait(100);
    frame(cx);
    let early = quads(cx);
    wait(250);
    frame(cx);
    let journal = cx.update(|_, app| view.read(app).doc.animation_frame());
    assert_ne!(
        early,
        quads(cx),
        "the box grows: {:?} {journal:?}",
        frames(&view, cx)
    );
}
