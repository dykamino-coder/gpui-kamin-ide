//! The elements that drawings refer to where the walk builds no box.
//!
//! A sprite of icons is hidden as a whole (`<svg style="display:none">`), and
//! its symbols are still shown by `<use>`: `display` of an ancestor does not
//! keep an element from being referred to (SVG 2 section 5.5, css-masking-1
//! section 6). Only what a drawing names is styled, in its own place of the
//! document for the selectors; the rest of a hidden subtree costs nothing.

use super::engine::{descend, run, visits};
use super::enter::enter;
use super::pending::Restore;
use super::sibling_survey::{Survey, Visit};
use crate::budget::admission::{Buffer, Error};
use crate::dom::Node;
use crate::dom::shadow::Scope;
use crate::dom::source_walk::{SourceWalk, Templates};
use crate::dom::tree_index::TreeIndex;
use crate::resources::svg_document::shared::{Inherited, Source, candidates};
use crate::style::css::VarMap;
use crate::style::generated::counters::Counters;
use crate::values::ValueCx;
use markup5ever_rcdom::{Handle, NodeData};
use std::collections::HashSet;
use std::rc::Rc;

/// The elements the drawings in `nodes` name and `nodes` does not hold,
/// with those they name in turn.
pub(in crate::dom) fn referred(
    root: &Handle,
    tree: &TreeIndex,
    scope: &Rc<Scope>,
    nodes: &[Node],
    vcx: ValueCx<'_>,
) -> Result<Vec<Source>, Error> {
    let mut found: Vec<Source> = Vec::new();
    let mut asked: HashSet<String> = HashSet::new();
    loop {
        let mut wanted = candidates(nodes, &found);
        wanted.retain(|id, _| asked.insert(id.clone()));
        if wanted.is_empty() {
            return Ok(found);
        }
        let targets = named(root, tree, wanted)?;
        if targets.is_empty() {
            return Ok(found);
        }
        // The elements are not boxes of the document (`TraversalState`).
        vcx.doc.traversal.begin_rebuild();
        let built = styled(root, tree, scope, &targets, &mut found, vcx);
        vcx.doc.traversal.abandon_rebuild();
        built?;
    }
}

/// The first element of the document with each of the ids `wanted`.
fn named(
    root: &Handle,
    tree: &TreeIndex,
    mut wanted: std::collections::HashMap<String, Option<u64>>,
) -> Result<Vec<Handle>, Error> {
    let mut targets = Vec::new();
    let mut walk = SourceWalk::new(root, Templates::None, tree.admission())?;
    while !wanted.is_empty()
        && let Some(node) = walk.try_next()?
    {
        let NodeData::Element { name, attrs, .. } = &node.data else {
            continue;
        };
        let attrs = attrs.borrow();
        let id = attrs.iter().find(|a| &*a.name.local == "id");
        if let Some(id) = id
            && let Some(known) = wanted.remove(&*id.value)
            && known != Some(node.key().packed())
            && &*name.ns == "http://www.w3.org/2000/svg"
        {
            targets.push(node.clone());
        }
    }
    Ok(targets)
}

enum Work<'a> {
    Visit(Visit<'a>),
    Leave(Restore, Box<Inherited>),
}

/// Builds each of `targets` under the records of its ancestors.
fn styled(
    root: &Handle,
    tree: &TreeIndex,
    scope: &Rc<Scope>,
    targets: &[Handle],
    found: &mut Vec<Source>,
    vcx: ValueCx<'_>,
) -> Result<(), Error> {
    let address = |h: &Handle| Rc::as_ptr(h) as usize;
    let wanted: HashSet<usize> = targets.iter().map(address).collect();
    let mut chain = HashSet::new();
    for target in targets {
        let mut at = super::probe::parent(target);
        while let Some(node) = at {
            if !chain.insert(address(&node)) {
                break;
            }
            at = super::probe::parent(&node);
        }
    }
    let admission = tree.admission();
    let sharing = super::element_sharing::ElementSharing::default();
    let mut path = Vec::new();
    let mut ancestors = Vec::new();
    let mut parent = Inherited::default();
    let mut work: Buffer<Work<'_>> = Buffer::default();
    let vars = Rc::new(VarMap::new());
    let children = Survey::children(root, tree);
    let mut jobs = visits(children, scope.clone(), vars, false, 1, vcx, 0)?;
    loop {
        while let Some(mut visit) = jobs.pop() {
            visit.referred = true;
            work.push(Work::Visit(visit), &admission)?;
        }
        let Some(next) = work.pop() else {
            return Ok(());
        };
        admission.work(1)?;
        let visit = match next {
            Work::Leave(restore, prior) => {
                ancestors.pop();
                parent = *prior;
                restore.apply(&mut path);
                continue;
            }
            Work::Visit(visit) => visit,
        };
        let here = address(visit.handle());
        if wanted.contains(&here) {
            let mut nodes = Vec::new();
            let mut only = Buffer::default();
            only.push(visit, &admission)?;
            let mut counters = Counters::isolated();
            run(only, tree, &mut counters, &mut path, &mut nodes, None)?;
            found.extend(nodes.into_iter().filter_map(|n| match n {
                Node::Element(e) => Some(Source {
                    root: e,
                    ancestors: ancestors.clone(),
                    parent: parent.clone(),
                }),
                Node::Text(_) => None,
            }));
        } else if chain.contains(&here) {
            let mut counters = Counters::isolated();
            let mut out = super::kids::Kids::default();
            let entered = enter(visit, tree, &sharing, &mut counters, &path, &mut out);
            if let Some(p) = entered {
                let (children, restore) = descend(&p, tree, &mut path)?;
                let next = parent.descend(&p.style);
                work.push(Work::Leave(restore, Box::new(parent)), &admission)?;
                ancestors.push(p.visit.handle().key().packed());
                parent = next;
                jobs = children;
            }
        }
    }
}
