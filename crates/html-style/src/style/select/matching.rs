//! Matching a selector against an element (`matches`), one algorithm for
//! every compound of it (selectors-4 §18 «match a complex selector against
//! an element»): the subject and each compound reached through a combinator
//! are tested by the same compound matcher (`compound`) with the element's
//! own context — its passport `Ancestor`, the ancestors above it, its
//! siblings `Sibs`, its dynamic state and the scoping root of the match
//! (`MatchCx`). Only the element differs between the compounds, never the
//! meaning of a simple selector. A pseudo-class the matcher does not
//! evaluate never matches and is counted (`SelectorUnsupported`).

use crate::dom::language;
use crate::dom::tree_index::HandleKey;
use crate::style::css::{Position, Prepared, PseudoKind, Selector};
use crate::style::select::{Ancestor, Sibs, Spot};

mod compound;
mod featureless;
mod nth;
mod pseudo;
use compound::compound;
use nth::{nth_of_holds_prepared, structural_at};
use pseudo::{host_holds, pseudo_holds};

/// What a match knows beyond the element and its tree: the scoping root
/// `:scope` names (css-cascade-6 §2.5; `None`: the root element,
/// selectors-4 §5.2.1).
#[derive(Clone, Copy, Default)]
pub struct MatchCx<'a> {
    pub scope: Option<&'a HandleKey>,
}

/// Match the selector against the node and its chain of ancestors.
///
/// `sibs` are the element siblings of the node in tree order: they decide
/// the sibling combinators `+` and `~` and `:nth-child(… of S)`.
pub fn matches(sel: &Selector, me: &Ancestor, path: &[Ancestor], sibs: Sibs) -> bool {
    complex(sel, me, path, sibs, MatchCx::default(), false)
}

/// `matches` with the scoping root of a scoped style rule.
pub fn matches_in(
    sel: &Selector,
    me: &Ancestor,
    path: &[Ancestor],
    sibs: Sibs,
    cx: MatchCx<'_>,
) -> bool {
    complex(sel, me, path, sibs, cx, false)
}

/// The originating element of a pseudo-element selector (`p::before`): the
/// whole selector except the subject's last pseudo, which names the layer
/// the caller builds.
pub fn matches_ignoring_pseudo(
    sel: &Selector,
    me: &Ancestor,
    path: &[Ancestor],
    sibs: Sibs,
) -> bool {
    complex(sel, me, path, sibs, MatchCx::default(), true)
}

/// The complex selector whose subject compound is `sel` matches `me`;
/// `origin`: the subject's last pseudo is left to the caller.
fn complex(
    sel: &Selector,
    me: &Ancestor,
    path: &[Ancestor],
    sibs: Sibs,
    cx: MatchCx<'_>,
    origin: bool,
) -> bool {
    crate::work::add!(StyleMatchAttempts, 1);
    if !me.matching.work(1) {
        return false;
    }
    // A featureless host (seen from its own shadow tree) has no ancestors
    // or siblings in that scope: only a `:host` compound matches it.
    if me.featureless.is_some() {
        return featureless::matches_featureless(sel, me).unwrap_or(false);
    }
    if !compound(sel, me, path, sibs, cx, origin) {
        return false;
    }
    // A sibling combinator: `+` is exactly the previous element sibling, `~`
    // any earlier one. The sibling shares the ancestors `path` of the node.
    if let Some(prev) = &sel.prev {
        let (prev_sel, adjacent) = (&prev.0, prev.1);
        let before = sibs.prev();
        let hit = |i: usize| complex(prev_sel, &before[i], path, sibs.at(i), cx, false);
        let found = if adjacent {
            !before.is_empty() && hit(before.len() - 1)
        } else {
            (0..before.len()).rev().any(hit)
        };
        if !found {
            return false;
        }
    }
    let Some(anc) = &sel.ancestor else {
        return true;
    };
    let (parent_sel, direct) = (&anc.0, anc.1);
    if direct {
        return !path.is_empty() && ancestor(parent_sel, path, path.len() - 1, cx);
    }
    (0..path.len())
        .rev()
        .any(|i| ancestor(parent_sel, path, i, cx))
}

/// The ancestor `path[at]` is the subject of `sel`: the same match, with the
/// ancestor's own siblings (kept in its passport, `Ancestor::peers`) and the
/// ancestors above it. An ancestor without kept siblings (a passport built
/// outside the walk) has none: a sibling combinator or `of S` then does not
/// match.
fn ancestor(sel: &Selector, path: &[Ancestor], at: usize, cx: MatchCx<'_>) -> bool {
    let node = &path[at];
    let sibs = match &node.peers {
        Some((all, pos)) => Sibs {
            all: &all[..],
            pos: *pos,
            is_elem: true,
            rc: Some(all),
        },
        None => Sibs::EMPTY,
    };
    complex(sel, node, &path[..at], sibs, cx, false)
}

#[cfg(test)]
mod tests;
