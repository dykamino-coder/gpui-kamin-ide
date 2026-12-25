//! Подготовленные функциональные аргументы принадлежат AST, а не процессному кэшу.

use super::*;
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
pub struct Prepared {
    pub raw: String,
    pub nth_cacheable: bool,
    pub list: Vec<Selector>,
    pub nth: Option<String>,
    pub anb: Option<AnB>,
    /// The argument is one selector that parsed; for `:not()`, every selector
    /// of its list parsed.
    pub single: bool,
    pub specificity: (u32, u32, u32),
    /// What matching evaluates, decided here once.
    pub kind: PseudoKind,
}

impl Selector {
    pub fn prepared(&self, raw: &str) -> Option<&Prepared> {
        self.arguments.iter().find(|p| p.raw == raw).map(Rc::as_ref)
    }

    /// Prepared argument and kind of the pseudo-class text `raw` of this selector.
    pub fn pseudo_of(&self, raw: &str) -> (Option<&Prepared>, PseudoKind) {
        let prepared = self.prepared(raw);
        let kind = prepared.map_or_else(|| PseudoKind::of(raw, false), |p| p.kind);
        (prepared, kind)
    }

    pub(super) fn prepare_arguments(&mut self, cx: &SelectorCx) {
        self.arguments = self
            .pseudo
            .iter()
            .chain(&self.also)
            .map(|raw| {
                let mut list = Vec::new();
                let mut nth = None;
                let mut anb = None;
                if let Some((name, arg)) = raw.split_once('(')
                    && let Some(arg) = arg.strip_suffix(')')
                {
                    match name {
                        "is" | "where" | "matches" | "any" => {
                            list = split_selector_list(arg)
                                .into_iter()
                                .filter_map(|s| Selector::parse_in(s.trim(), cx))
                                .filter(|s| !s.has_pseudo_element())
                                .collect();
                        }
                        "host" | "host-context" | "slotted" => {
                            list.extend(Selector::parse_in(arg, cx))
                        }
                        "not" => {
                            list = split_selector_list(arg)
                                .into_iter()
                                .filter_map(|s| Selector::parse_in(s, cx))
                                .collect()
                        }
                        "has" => {
                            list = split_selector_list(arg)
                                .into_iter()
                                .filter_map(|s| {
                                    let s = s.trim();
                                    let rest = if s.starts_with(['>', '+', '~']) {
                                        &s[1..]
                                    } else {
                                        s
                                    };
                                    Selector::parse_in(rest.trim(), cx)
                                })
                                .collect()
                        }
                        "has-slotted" => {
                            list = split_selector_list(arg)
                                .into_iter()
                                .filter_map(|s| Selector::parse_in(s, cx))
                                .collect()
                        }
                        "nth-child" | "nth-last-child" | "nth-of-type" | "nth-last-of-type" => {
                            anb = AnB::parse(arg);
                            if matches!(name, "nth-child" | "nth-last-child")
                                && let Some((formula, parsed)) =
                                    super::pseudo::nth_of_parts_in(arg, cx)
                            {
                                anb = AnB::parse(&formula);
                                nth = Some(formula);
                                list = parsed;
                            }
                        }
                        _ => {}
                    }
                }
                // `:not()` takes a selector list that is not forgiving (selectors-4
                // §4.3): it holds when every selector of it parsed.
                let single = match raw.strip_prefix("not(").and_then(|s| s.strip_suffix(")")) {
                    Some(arg) => !list.is_empty() && split_selector_list(arg).len() == list.len(),
                    None => list.len() == 1,
                };
                let name = raw.split_once('(').map_or(raw.as_str(), |(name, _)| name);
                let lower = raw.to_ascii_lowercase();
                // The ranks hold for one walk: link, state and scope matches vary within it.
                let nth_cacheable = ![
                    "link", "visited", "target", "host", "slotted", "hover", "active", "focus",
                    "scope",
                ]
                .iter()
                .any(|name| lower.contains(name));
                let kind = match PseudoKind::of(raw, nth.is_some()) {
                    PseudoKind::Has(id) => PseudoKind::Has(namespace_id(id, &list)),
                    kind => kind,
                };
                let specificity = kind.specificity(name, &list);
                Rc::new(Prepared {
                    kind,
                    raw: raw.clone(),
                    nth_cacheable,
                    list,
                    nth,
                    anb,
                    single,
                    specificity,
                })
            })
            .collect();
    }
}

// An identical argument in two sheets can bind the same prefix to different URIs.
fn namespace_id(id: u64, list: &[Selector]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut hash);
    let mut bound = false;
    let mut stack: Vec<_> = list.iter().collect();
    while let Some(sel) = stack.pop() {
        for attr in &sel.attrs {
            if let Some(uri) = &attr.namespace {
                bound = true;
                uri.hash(&mut hash);
            }
        }
        stack.extend(sel.arguments.iter().flat_map(|p| &p.list));
        stack.extend(sel.prev.iter().map(|p| &p.0));
        stack.extend(sel.ancestor.iter().map(|p| &p.0));
    }
    if bound { hash.finish() } else { id }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prepared_arguments_keep_case_namespace_and_nth_list() {
        let sel = Selector::parse(":is(.Upper, :unknown):nth-child(2n of .Keep)").unwrap();
        assert_eq!(
            sel.prepared("is(.Upper, :unknown)").unwrap().list[0].classes,
            ["Upper"]
        );
        let nth = sel.prepared("nth-child(2n of .Keep)").unwrap();
        assert_eq!(nth.nth.as_deref(), Some("2n"));
        assert!(nth.anb.unwrap().matches(4));
        assert_eq!(nth.list.len(), 1);
    }
}
