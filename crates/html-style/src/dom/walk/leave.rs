//! Выход из элемента после детей: псевдоэлементы и закрытие счётчиков.
use super::{
    animation_frames::animation_frames, details_content, finish_element::finish_element,
    pending::Pending,
};
use crate::dom::*;
use crate::style::computed::Display;
use crate::style::select::Ancestor;

pub(super) fn leave(
    mut p: Box<Pending<'_>>,
    path: &[Ancestor],
    counters: &mut crate::style::generated::counters::Counters,
    mut children: Vec<Node>,
    out: &mut super::kids::Kids,
    invalidation: Option<&mut crate::dom::invalidation::Invalidation>,
) -> Result<(), crate::budget::admission::Error> {
    let node_id = p.visit.handle().key().packed();
    let rules = &p.visit.scope.rules;
    let frames = &p.visit.scope.frames;
    let vars = &p.vars;
    let me = &p.me;
    let sibs = p.visit.sibs();
    let vcx = p.visit.vcx;
    if p.hidden {
        children
            .retain(|n| matches!(n, Node::Element(c) if c.style.cascaded().reset_context.col_role == Some(0)));
        counters.leave();
        vcx.doc.traversal.record_element(p.visit.handle());
        if let Some(invalidation) = invalidation {
            invalidation.visit(&p.visit.scope.rules, &p.tag, &p.attrs, node_id);
        }
        out.push(Node::Element(Element {
            marks: Default::default(),
            list_item: None,
            node_id,
            anim: None,
            inline: false,
            tag: p.tag,
            style: p.style.into(),
            first_letter: None,
            first_line: None,
            children: children.into(),
            attrs: p.attrs,
        }));
        return Ok(());
    }
    if let Some(el) = pseudo_box(
        &p.visit.scope,
        &p.candidates,
        vars,
        counters,
        me,
        path,
        sibs,
        "after",
        &p.attrs,
        vcx,
    ) {
        children.push(Node::Element(el));
    }
    let scroll_pseudos = scroll_marker_pass(
        &p.visit.scope,
        &p.candidates,
        vars,
        counters,
        me,
        path,
        sibs,
        &p.tag,
        &p.style,
        &p.attrs,
        &mut children,
        vcx,
    )?;
    if let Some(el) = pseudo_box(
        &p.visit.scope,
        &p.candidates,
        vars,
        counters,
        me,
        path,
        sibs,
        "scroll-marker",
        &p.attrs,
        vcx,
    ) {
        children.push(Node::Element(el));
    }
    let holds_columns = matches!(p.tag.as_str(), "table" | "colgroup")
        || p.style.reset_context.col_role == Some(1)
        || matches!(
            p.style.reset_box_layout.display,
            Some(Display::Table | Display::InlineTable)
        );
    if !holds_columns {
        children
            .retain(|n| !matches!(n, Node::Element(c) if c.style.cascaded().reset_context.col_role.is_some()));
    }
    if let Some(scope) = p.style_scope.take() {
        counters.leave_style_scope(scope);
    }
    if p.box_level {
        counters.leave();
    }
    vcx.doc.traversal.record_element(p.visit.handle());
    // A rebuild for attribute mutations collects the restyled elements as
    // the walk leaves them (`dom::invalidation`).
    if let Some(invalidation) = invalidation {
        invalidation.visit(&p.visit.scope.rules, &p.tag, &p.attrs, node_id);
    }
    for kid in &mut children {
        if let Node::Element(c) = kid
            && c.tag.starts_with("::")
        {
            c.style.cascaded_mut().reset_positioned.implicit_anchor = Some(node_id);
        }
    }
    if p.tag == "details" {
        children = details_content::wrap(children, &p.attrs, rules, vars, me, path, sibs, vcx);
    }
    if let Some(own) = p.style.reset_text_box.first_letter_own.as_deref()
        && let Some(spec) = own.reset_context.animation.as_ref()
        && let Some(track) = animation_frames(own, frames, vars, None, vcx)
    {
        if spec.frozen() {
            if let Some(sample) = crate::style::animation::sample_at(&track, spec, 0.0, vcx) {
                p.style.sample_first_letter(sample);
            }
        } else {
            p.style.set_first_letter_frames(track);
        }
    }
    let mut anim = animation_frames(&p.style, frames, vars, p.important.as_ref(), vcx);
    // A running transition plays where no keyframe animation does
    // (`style::animation::transition`), while the element's style lists one
    // of its properties: one it no longer lists is cancelled (css-transitions-1
    // §3), whichever path built the box.
    let listed = |t: &crate::style::animation::transition::Transition| {
        (p.style.reset_context.transition)
            .is_some_and(|timing| timing.properties.intersects(t.properties))
    };
    if anim.is_none()
        && let Some(running) = vcx
            .doc
            .element_states
            .transition(node_id)
            .filter(|t| listed(t))
    {
        anim = Some(running.play(&mut p.style));
    }
    finish_element(
        p.style,
        children,
        p.tag,
        p.attrs,
        anim,
        p.list_item,
        node_id,
        p.first_letter,
        p.first_line,
        scroll_pseudos,
        out,
        vcx,
    )
}
