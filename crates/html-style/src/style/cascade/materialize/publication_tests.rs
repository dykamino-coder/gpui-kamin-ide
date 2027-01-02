//! Контракт публикации: смена входов заменяет handle, used-правки не меняют
//! старую computed-стадию и наблюдаемые операнды геометрии коробки.

use super::tests::element;
use super::*;
use crate::style::values::value::Len;

#[test]
fn cache_hits_reuse_publication_after_used_sizing() {
    let parsed = crate::dom::parse(
        r#"<body style="font-size:20px"><p style="width:50%;height:2em;margin-left:3px;padding-left:4px">x</p></body>"#,
        "",
    );
    let vcx = parsed.values();
    let root = Rc::new(Computed::default());
    materialize(&parsed.nodes, &root, vcx);
    let p = element(&parsed.nodes, "p");
    let (_, parent) = p.style.slot().with_parent().unwrap();
    let held = p.style.published().unwrap();
    let mut copy = p.clone();
    copy.style.used_mut().reset_box_layout.width = Some(Len::Px(70.0));
    copy.style.used_mut().reset_box_layout.height = Some(Len::Px(80.0));
    materialize(&parsed.nodes, &root, vcx);
    let hit = p
        .style
        .slot()
        .get(p.style.cascaded(), &parent, inputs(vcx))
        .unwrap();
    assert!(held.ptr_eq(&hit.handle));
    let mut boxed = box_style(&BoxStyle::shared(parent), &copy.style, vcx);
    assert_eq!(boxed.reset_box_layout.width, Some(Len::Px(70.0)));
    assert_eq!(boxed.reset_box_layout.height, Some(Len::Px(80.0)));
    assert_eq!(boxed.reset_box_layout.margin.left, Some(Len::Px(3.0)));
    assert_eq!(boxed.reset_box_layout.padding.left, Some(Len::Px(4.0)));
    boxed.reset_box_layout.width = Some(Len::Px(90.0));
    assert_eq!(held.reset_box_layout.width, Some(Len::Pct(0.5)));
    assert_eq!(held.reset_box_layout.height, Some(Len::Px(40.0)));
    assert!(std::ptr::eq::<Computed>(
        &*held,
        &*boxed.element_style.as_ref().unwrap().computed,
    ));
}

#[test]
fn restyle_replaces_publication_and_preserves_retained_reader() {
    let parsed = crate::dom::parse(
        r#"<body style="font-size:20px"><p style="width:2em">x</p></body>"#,
        "",
    );
    let vcx = parsed.values();
    materialize(&parsed.nodes, &Rc::new(Computed::default()), vcx);
    let p = element(&parsed.nodes, "p");
    let (_, parent) = p.style.slot().with_parent().unwrap();
    let held = p.style.published().unwrap();
    let mut copy = p.clone();
    copy.style.used_mut().reset_box_layout.width = Some(Len::Px(99.0));
    copy.style.cascaded_mut().inh.font.font_size = Some(Len::Px(30.0));
    assert!(copy.style.slot().with_parent().is_none());
    assert!(copy.style.used_rc().is_none());
    let nodes = [Node::Element(copy)];
    materialize(&nodes, &parent, vcx);
    let updated = element(&nodes, "p").style.published().unwrap();
    assert!(!held.ptr_eq(&updated));
    assert_eq!(held.reset_box_layout.width, Some(Len::Px(40.0)));
    assert_eq!(updated.reset_box_layout.width, Some(Len::Px(60.0)));
    assert!(p.style.published().unwrap().ptr_eq(&held));
}

#[test]
fn parent_edit_rematerializes_descendants_and_retains_the_unchanged_branch() {
    let parsed = crate::dom::parse(
        r#"<style>section,article{font-size:10px}i{width:2em}</style>
        <section style="opacity:.2"><i>x</i></section>
        <article style="opacity:.8"><i>y</i></article>"#,
        "",
    );
    let vcx = parsed.values();
    let root = Rc::new(Computed::default());
    materialize(&parsed.nodes, &root, vcx);
    let section = element(&parsed.nodes, "section");
    let article = element(&parsed.nodes, "article");
    let (_, parent) = section.style.slot().with_parent().unwrap();
    let before = element(&section.children, "i").style.published().unwrap();
    let untouched = element(&article.children, "i").style.published().unwrap();
    let mut edited = section.clone();
    edited.style.cascaded_mut().inh.font.font_size = Some(Len::Px(20.0));
    let nodes = [Node::Element(edited), Node::Element(article.clone())];
    materialize(&nodes, &parent, vcx);
    let after = element(&element(&nodes, "section").children, "i")
        .style
        .published()
        .unwrap();
    let retained = element(&element(&nodes, "article").children, "i")
        .style
        .published()
        .unwrap();
    assert_eq!(before.reset_box_layout.width, Some(Len::Px(20.0)));
    assert_eq!(after.reset_box_layout.width, Some(Len::Px(40.0)));
    assert!(untouched.ptr_eq(&retained));
    assert!(!materialize_changed(&nodes, &parent, vcx));
}

#[test]
fn inherited_explicit_and_environment_inputs_control_cache_misses() {
    let parsed = crate::dom::parse(
        r#"<body style="font-size:20px;padding-left:3px"><p>x</p><span style="padding-left:inherit">x</span><i style="font-size:2vw">x</i></body>"#,
        "",
    );
    let vcx = parsed.values();
    materialize(&parsed.nodes, &Rc::new(Computed::default()), vcx);
    let p = element(&parsed.nodes, "p");
    let span = element(&parsed.nodes, "span");
    let (_, parent) = p.style.slot().with_parent().unwrap();
    let held = p.style.published().unwrap();
    let mut other = (*parent).clone();
    other.reset_box_layout.padding.left = Some(Len::Px(9.0));
    let generation = inputs(vcx);
    let get = |style: &SharedStyle, parent: &Computed, generation| {
        style.slot().get(style.cascaded(), parent, generation)
    };
    assert!(
        get(&p.style, &other, generation)
            .unwrap()
            .handle
            .ptr_eq(&held)
    );
    assert!(get(&span.style, &other, generation).is_none());
    other.inh.font.font_size = Some(Len::Px(30.0));
    assert!(get(&p.style, &other, generation).is_none());
    assert!(get(&p.style, &parent, (generation.0 + 1, generation.1)).is_none());
    // A new viewport size misses only a style whose values read it.
    let mut viewport = generation.1;
    viewport.0[0] = (vcx.viewport.0 + 1.0).to_bits();
    assert!(get(&p.style, &parent, (generation.0, viewport)).is_some());
    let i = element(&parsed.nodes, "i");
    let (_, body) = i.style.slot().with_parent().unwrap();
    assert!(get(&i.style, &body, generation).is_some());
    assert!(get(&i.style, &body, (generation.0, viewport)).is_none());
    let mut inset = generation.1;
    inset.1[0] = 12f32.to_bits();
    assert!(get(&i.style, &body, (generation.0, inset)).is_none());
    assert!(get(&p.style, &parent, (generation.0, inset)).is_some());
    assert_eq!(held.inh.font.font_size, Some(Len::Px(20.0)));
    assert_eq!(
        span.style
            .slot()
            .with_parent()
            .unwrap()
            .0
            .reset_box_layout
            .padding
            .left,
        Some(Len::Px(3.0))
    );
}

#[test]
fn container_input_is_published_before_handle_and_legacy_are_shared() {
    let parsed = crate::dom::parse("<p>x</p>", "");
    let vcx = parsed.values();
    let root = Rc::new(Computed::default());
    materialize(&parsed.nodes, &root, vcx);
    let p = element(&parsed.nodes, "p");
    let held = p.style.published().unwrap();
    let size = (Some(240.0), Some(120.0));
    assert!(p.style.slot().set_container_size(size));
    materialize(&parsed.nodes, &root, vcx);
    let updated = p.style.published().unwrap();
    let legacy = p.style.computed();
    assert!(!held.ptr_eq(&updated));
    assert_eq!(held.reset_context.cq_size, (None, None));
    assert_eq!(updated.reset_context.cq_size, size);
    assert!(std::ptr::eq::<Computed>(&*updated, &*legacy));
    materialize(&parsed.nodes, &root, vcx);
    assert!(updated.ptr_eq(&p.style.published().unwrap()));
}

#[test]
fn changed_signal_tracks_publication_not_parent_pointer_rebinding() {
    let parsed = crate::dom::parse("<p style=font-size:10vw>x</p>", "");
    let vcx = parsed.values();
    let root = Rc::new(Computed::default());
    assert!(materialize_changed(&parsed.nodes, &root, vcx));
    assert!(!materialize_changed(
        &parsed.nodes,
        &Rc::new((*root).clone()),
        vcx
    ));
    assert!(materialize_changed(
        &parsed.nodes,
        &root,
        vcx.with_viewport((800., 600.))
    ));
    let viewport = vcx.with_viewport((800., 600.));
    assert!(!materialize_changed(&parsed.nodes, &root, viewport));
    assert!(
        element(&parsed.nodes, "p")
            .style
            .slot()
            .set_container_size((Some(240.), None))
    );
    assert!(materialize_changed(&parsed.nodes, &root, viewport));
    assert!(!materialize_changed(&parsed.nodes, &root, viewport));
}

#[test]
fn a_new_viewport_size_republishes_only_styles_that_read_it() {
    // `vw` in a margin is resolved by the box tree (`resolve_viewport`), not
    // at the computed stage: only the font size and container units fold here.
    let parsed = crate::dom::parse(
        "<div><p>a</p><em style=margin-left:5vw>b</em><b style=font-size:calc(1em+1vmin)>c</b>\
         <s style=width:10cqw>d</s></div>",
        "",
    );
    let root = Rc::new(Computed::default());
    let at = |w: f32| parsed.values().with_viewport((w, 600.));
    let published = |tag| element(&parsed.nodes, tag).style.published().unwrap();
    materialize(&parsed.nodes, &root, at(800.));
    let tags = ["div", "p", "em", "b", "s"];
    let before: Vec<_> = tags.iter().map(|tag| published(tag)).collect();
    assert!(materialize_changed(&parsed.nodes, &root, at(801.)));
    for (n, tag) in tags.iter().enumerate() {
        let kept = before[n].ptr_eq(&published(tag));
        assert_eq!(kept, n < 3, "{tag}");
    }
    assert!(!materialize_changed(&parsed.nodes, &root, at(801.)));
}
