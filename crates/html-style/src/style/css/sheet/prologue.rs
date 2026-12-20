//! The prologue of a style sheet: where its `@namespace` rules are valid.
//!
//! css-namespaces-3 §2: «Any @namespace rules must follow all @charset and
//! @import rules and precede all other non-ignored at-rules and style rules
//! in a style sheet»; css-cascade-5 §6.4.2 lets `@layer` statements precede
//! `@import` too, so they keep the prologue open only before the first
//! `@import` or `@namespace`. The state moves only on a rule the parser keeps:
//! an ignored rule (an unknown at-rule, a statement form of a block at-rule,
//! a style rule whose selector is invalid, a `@namespace` out of place or
//! malformed) changes nothing. Blink keeps the same order as the set of rule
//! kinds still allowed (`CSSParserImpl::ConsumeRuleList`, `allowed_rules`),
//! and a rule that fails to parse leaves it as it was.

use super::*;

/// How far a style sheet's top-level rule list has come.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Prologue {
    /// Nothing but `@layer` statements yet.
    #[default]
    Layers,
    /// An `@import` or `@namespace` came, nothing else after it.
    Imports,
    /// Another rule came: a `@namespace` now is invalid.
    Closed,
}

/// A top-level rule the parser keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kept {
    LayerStatement,
    Import,
    Namespace,
    Other,
}

impl Prologue {
    pub(super) fn admits_namespace(self) -> bool {
        self != Self::Closed
    }

    /// The state past the kept rule `rule`.
    pub(super) fn after(self, rule: Kept) -> Self {
        match (self, rule) {
            (Self::Closed, _) | (_, Kept::Other) => Self::Closed,
            (Self::Layers, Kept::LayerStatement) => Self::Layers,
            (Self::Imports, Kept::LayerStatement) => Self::Closed,
            (_, Kept::Import | Kept::Namespace) => Self::Imports,
        }
    }
}

/// The ASCII-lowercase at-keyword that starts the head of an at-rule.
pub(super) fn at_name(head: &str) -> String {
    let head = head.trim();
    let end = (head.char_indices().skip(1))
        .find(|&(_, c)| c.is_whitespace() || matches!(c, '"' | '\'' | '(' | ';' | '{'))
        .map_or(head.len(), |(at, _)| at);
    head[..end].to_ascii_lowercase()
}

/// The kept rule a statement at-rule `name` is (`@namespace` aside); `None`:
/// it is ignored (`@charset` is no rule, a block at-rule needs its block).
pub(super) fn statement(name: &str) -> Option<Kept> {
    match name {
        "@import" => Some(Kept::Import),
        "@layer" => Some(Kept::LayerStatement),
        _ => None,
    }
}

/// The kept rule a block at-rule `name` is; `None`: the parser ignores it.
pub(super) fn block(name: &str) -> Option<Kept> {
    let bare = name.strip_prefix('@')?;
    let statement_only = matches!(bare, "import" | "namespace");
    (top_level_at_rule(bare) && !statement_only).then_some(Kept::Other)
}

#[cfg(test)]
mod tests;
