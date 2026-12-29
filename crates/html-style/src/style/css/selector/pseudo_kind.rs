//! Kind of a pseudo-class, decided once when the selector is parsed (Blink
//! `CSSSelector::PseudoType`, Stylo `NonTSPseudoClass`). Matching dispatches on
//! the kind instead of re-reading the pseudo-class text for every element.
//! The text stays on the selector for the layers that apply states later.

/// Position test of a structural pseudo-class (selectors-4 §14.3–§14.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Position {
    First,
    Last,
    Only,
    Nth,
    NthLast,
}

/// Dynamic element states a pseudo-class reads (selectors-4 §9, §10): the
/// matcher reads them from the element (`Ancestor::state`), so a state
/// pseudo-class holds in any compound of a selector. The document keeps the
/// states of its elements; a change of them restyles the elements whose
/// matched rules read them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct ElementState(pub u32);

impl ElementState {
    pub const NONE: Self = Self(0);
    pub const HOVER: Self = Self(1);
    pub const ACTIVE: Self = Self(1 << 1);
    pub const FOCUS: Self = Self(1 << 2);
    pub const FOCUS_VISIBLE: Self = Self(1 << 3);
    pub const FOCUS_WITHIN: Self = Self(1 << 4);
    pub const TARGET: Self = Self(1 << 5);
    pub const TARGET_WITHIN: Self = Self(1 << 6);

    /// Every bit of `other` is set here.
    pub fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    pub fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    /// The bits set in exactly one of the two.
    pub fn difference(self, other: Self) -> Self {
        Self(self.0 ^ other.0)
    }

    pub fn intersects(self, other: Self) -> bool {
        self.0 & other.0 != 0
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// The state a pseudo-class name reads.
    fn of(name: &str) -> Option<Self> {
        Some(match name {
            "hover" => Self::HOVER,
            "active" => Self::ACTIVE,
            "focus" => Self::FOCUS,
            "focus-visible" => Self::FOCUS_VISIBLE,
            "focus-within" => Self::FOCUS_WITHIN,
            "target" => Self::TARGET,
            "target-within" => Self::TARGET_WITHIN,
            _ => return None,
        })
    }
}

/// What the base cascade evaluates for one pseudo-class.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PseudoKind {
    /// `:not(S)`.
    Not,
    /// `:is()`, `:where()` and the legacy `:matches()`/`:any()`.
    Is,
    /// `:has(R)` with the identity of its argument (`has_argument_id`).
    Has(u64),
    /// `:has-slotted` and `:has-slotted(S)`.
    HasSlotted,
    /// `:host` and `:host(S)`.
    Host,
    Link,
    Visited,
    /// `:any-link`: a link, visited or not (selectors-4 §8.1).
    AnyLink,
    /// `:dir(rtl)` (`true`) or any other direction (`false`).
    Dir(bool),
    TargetCurrent,
    /// `:checked`: the checkedness kept by `dom::form_state`.
    Checked,
    /// A state of a form control (`:enabled`, `:required`, …).
    Control(super::ControlState),
    /// `:read-write` (`true`) or `:read-only` (`false`).
    Editable(bool),
    Root,
    /// `:scope`: the scoping root of the match, else the root element
    /// (selectors-4 §5.2.1).
    Scope,
    Empty,
    /// `:defined` (HTML §4.13.3): without custom element definitions only
    /// a name that is not a valid custom element name is defined.
    Defined,
    /// `:lang(…)`; the ranges are read from the text.
    Lang,
    /// `:nth-child(An+B of S)` (`false`) or `:nth-last-child(An+B of S)` (`true`).
    NthOf(bool),
    /// `:first-child` … `:nth-last-of-type()`; `true` counts siblings of the same type.
    Structural(Position, bool),
    /// A dynamic state of the element (`:hover`, `:focus`, …).
    State(ElementState),
    /// A pseudo-element: it never matches the originating element itself;
    /// the layer of that pseudo-element matches the rest of the selector.
    Element,
    /// Known to the parser, not evaluated by the matcher: never matches and is
    /// counted (`SelectorUnsupported`).
    Unsupported,
}

impl PseudoKind {
    /// Kind of the lower-cased pseudo-class text `raw`; `nth_of` tells whether its
    /// prepared argument is an `of S` form.
    pub fn of(raw: &str, nth_of: bool) -> Self {
        let functional = |name: &str| {
            raw.strip_prefix(name)
                .and_then(|r| r.strip_prefix('('))
                .and_then(|r| r.strip_suffix(')'))
        };
        if raw == "host" || raw.starts_with("host(") {
            return Self::Host;
        }
        if raw.starts_with("has-slotted") {
            return Self::HasSlotted;
        }
        if functional("not").is_some() {
            return Self::Not;
        }
        if ["is", "where", "matches", "any"]
            .iter()
            .any(|name| functional(name).is_some())
        {
            return Self::Is;
        }
        if let Some(arg) = functional("dir") {
            return Self::Dir(arg.trim().eq_ignore_ascii_case("rtl"));
        }
        if functional("lang").is_some() {
            return Self::Lang;
        }
        if let Some(arg) = functional("has") {
            return Self::Has(has_argument_id(arg));
        }
        let name = raw.split_once('(').map_or(raw, |(name, _)| name);
        match name {
            "nth-child" | "nth-last-child" if nth_of && raw.contains('(') => {
                return Self::NthOf(name == "nth-last-child");
            }
            _ => {}
        }
        if super::pseudo::is_pseudo_element(name) {
            return Self::Element;
        }
        if let Some(state) = ElementState::of(raw) {
            return Self::State(state);
        }
        if let Some(state) = super::ControlState::of(raw) {
            return Self::Control(state);
        }
        let structural = |position, of_type| Self::Structural(position, of_type);
        match (raw, name) {
            ("link", _) => Self::Link,
            ("visited", _) => Self::Visited,
            ("any-link", _) => Self::AnyLink,
            ("target-current", _) => Self::TargetCurrent,
            ("checked", _) => Self::Checked,
            ("read-write", _) => Self::Editable(true),
            ("read-only", _) => Self::Editable(false),
            ("root", _) => Self::Root,
            ("scope", _) => Self::Scope,
            ("empty", _) => Self::Empty,
            ("defined", _) => Self::Defined,
            (_, "first-child") => structural(Position::First, false),
            (_, "last-child") => structural(Position::Last, false),
            (_, "only-child") => structural(Position::Only, false),
            (_, "nth-child") => structural(Position::Nth, false),
            (_, "nth-last-child") => structural(Position::NthLast, false),
            (_, "first-of-type") => structural(Position::First, true),
            (_, "last-of-type") => structural(Position::Last, true),
            (_, "only-of-type") => structural(Position::Only, true),
            (_, "nth-of-type") => structural(Position::Nth, true),
            (_, "nth-last-of-type") => structural(Position::NthLast, true),
            _ => Self::Unsupported,
        }
    }

    /// The dynamic states this pseudo-class reads on its own element.
    pub fn state(self) -> ElementState {
        match self {
            Self::State(state) => state,
            _ => ElementState::NONE,
        }
    }

    /// The specificity this pseudo-class adds to its compound (selectors-4
    /// §17): `:where()` adds nothing; `:is()`, `:not()` and `:has()` add the
    /// most specific selector of their list; `:nth-child(… of S)` and
    /// `:host(S)` add a pseudo-class and that selector; a pseudo-element adds
    /// a type selector, `::slotted(S)` also its argument (css-shadow-1 §4.2.1);
    /// any other pseudo-class adds one class. `name` is the lower-cased name
    /// without its argument; `list` the parsed argument selectors.
    pub fn specificity(self, name: &str, list: &[super::Selector]) -> (u32, u32, u32) {
        let most = || {
            list.iter()
                .map(super::Selector::specificity)
                .max()
                .unwrap_or_default()
        };
        let plus = |(a, b, c): (u32, u32, u32), (d, e, f): (u32, u32, u32)| (a + d, b + e, c + f);
        match self {
            Self::Is if name == "where" => (0, 0, 0),
            Self::Is | Self::Not | Self::Has(_) => most(),
            Self::NthOf(_) | Self::Host => plus((0, 1, 0), most()),
            Self::Element => plus((0, 0, 1), most()),
            _ => (0, 1, 0),
        }
    }
}

/// Identity of a `:has()` argument text: the key of the marks that `:has()`
/// matching leaves on anchors.
pub fn has_argument_id(arg: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    arg.hash(&mut h);
    h.finish()
}

#[cfg(test)]
mod tests;
