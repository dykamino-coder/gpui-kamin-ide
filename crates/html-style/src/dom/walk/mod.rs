//! Обход html5ever-дерева: каскад и сборка узлов (walk).

mod ancestor;
mod engine;
mod enter;
mod kids;
mod leave;
mod marker;
mod pending;
mod probe;
mod referred;
pub use probe::{Chains, Probed, ProbedRest, probe};
mod sibling_survey;
mod subtree;
pub use ancestor::element_attrs;
pub(super) use engine::walk_children;
pub(super) use referred::referred;
pub use subtree::{Subtree, shallow, subtree};

mod text_nodes;

mod cascade;
mod form_appearance;
mod own_vars;

mod animation_frames;
mod details_content;
mod element_sharing;
mod finish_element;
mod pseudo_styles;
mod revalidation;
mod style_normalization;
mod visited_match;

use super::{content, initial_pseudos, language, presentational_hints};
