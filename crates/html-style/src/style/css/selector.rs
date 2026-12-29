//! Селекторы: разбор, специфичность, псевдоклассы и псевдоэлементы.

use crate::style::css::*;

mod anb;
pub use anb::AnB;
mod compound;
mod control_state;
pub use control_state::ControlState;
mod prepared;
pub use prepared::Prepared;
mod pseudo;
mod pseudo_kind;
use pseudo::{is_element_backed, is_pseudo_element, known_pseudo};
pub use pseudo::{nth_of_parts, split_selector_list};
pub use pseudo_kind::{ElementState, Position, PseudoKind, has_argument_id};

/// Ограничение пространства имён типа; имя хранится отдельно от него.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TypeNamespace {
    #[default]
    Any,
    Xhtml,
    Foreign,
}

/// Простой селектор — ровно то подмножество, которое встречается на практике.
#[derive(Clone, Debug, PartialEq)]
pub struct Selector {
    pub arguments: Vec<std::rc::Rc<Prepared>>,
    pub tag: Option<String>,
    pub tag_namespace: TypeNamespace,
    /// Контекст пространства для отложенного разбора списков `:is()`/`:where()`.
    pub argument_namespace: TypeNamespace,
    pub id: Option<String>,
    pub classes: Vec<String>,
    /// Атрибутные условия: `[href]`, `[type="text"]`, `[lang|=en]`.
    pub attrs: Vec<AttrSel>,
    /// Псевдокласс `:hover` и т.п. — применяется отдельным слоем.
    pub pseudo: Option<String>,
    /// Остальные псевдоклассы компаунда: `li:first-child:last-child` несёт
    /// в `pseudo` последний, прочие копятся здесь и обязаны выполниться все.
    /// Element-backed pseudo chains retain their originating pseudo here too.
    pub also: Vec<String>,
    /// Предок для `.a .b` и `.a > .b`. Прямой ли — во втором поле.
    pub ancestor: Option<Box<(Selector, bool)>>,
    /// Предыдущий сосед для `.a + .b` и `.a ~ .b`. Смежный ли — во втором
    /// поле (`+` — ровно предыдущий, `~` — любой раньше).
    pub prev: Option<Box<(Selector, bool)>>,
    /// Явный универсальный селектор `*` в компаунде: безликий хост тени он не
    /// берёт (selectors-4 §featureless; `*:host` — `featureless-002`).
    pub universal: bool,
}

mod attribute;
pub use attribute::AttrSel;

impl Selector {
    /// Специфичность как в CSS: (id, класс+псевдо, тег). Сравнивается лексикографически.
    pub fn specificity(&self) -> (u32, u32, u32) {
        let mut s = (
            self.id.is_some() as u32,
            self.classes.len() as u32 + self.attrs.len() as u32,
            self.tag.is_some() as u32,
        );
        // Псевдокласс — +1 к классам, а `of S` добавляет ещё специфичность
        // самого специфичного селектора списка (селекторы-4 §specificity):
        // `:nth-child(even of .foo, #bar)` весит как псевдо + id.
        for p in self.pseudo.iter().chain(self.also.iter()) {
            // Every pseudo-class of a parsed compound has its prepared
            // argument; a compound assembled by hand weighs by its kind.
            let m = self.prepared(p).map_or_else(
                || {
                    let name = p.split_once('(').map_or(p.as_str(), |(name, _)| name);
                    PseudoKind::of(p, false).specificity(name, &[])
                },
                |p| p.specificity,
            );
            s = (s.0 + m.0, s.1 + m.1, s.2 + m.2);
        }
        if let Some(anc) = &self.ancestor {
            let a = anc.0.specificity();
            s = (s.0 + a.0, s.1 + a.1, s.2 + a.2);
        }
        if let Some(prev) = &self.prev {
            let a = prev.0.specificity();
            s = (s.0 + a.0, s.1 + a.1, s.2 + a.2);
        }
        s
    }

    /// The element states any compound or argument of the selector reads.
    pub fn states(&self) -> ElementState {
        let own = (self.pseudo.iter().chain(&self.also)).map(|p| self.pseudo_of(p).1.state());
        let args = (self.arguments.iter()).flat_map(|p| p.list.iter().map(Selector::states));
        let linked = [&self.ancestor, &self.prev]
            .into_iter()
            .flatten()
            .map(|l| l.0.states());
        (own.chain(args).chain(linked)).fold(ElementState::NONE, ElementState::union)
    }

    /// Есть ли псевдоэлемент в предмете селектора: внутри `:is()` такой
    /// аргумент негоден и прощается (selectors-4 §4.2).
    pub fn has_pseudo_element(&self) -> bool {
        self.pseudo.as_deref().is_some_and(is_pseudo_element)
            || self.also.iter().any(|p| is_pseudo_element(p))
    }

    /// `.card > .title`, `.card .title`, `div.card` — всё сюда.
    pub fn parse(raw: &str) -> Option<Selector> {
        Selector::parse_in(raw, &SelectorCx::default())
    }

    /// `parse` inside a stylesheet: type selectors see its `@namespace`
    /// prologue (`cx`).
    pub fn parse_in(raw: &str, cx: &SelectorCx) -> Option<Selector> {
        // Разбивка на составные части и комбинаторы МЕЖДУ ними. Внутри скобок
        // `+` и `~` — не комбинаторы, а часть записи `2n+1` в `:nth-child()`.
        // Пробел — комбинатор потомка, если рядом нет знакового.
        let mut tokens: Vec<Result<String, u8>> = vec![];
        let mut depth = 0i32;
        let mut cur = String::new();
        for ch in raw.chars() {
            match ch {
                '(' | '[' => {
                    depth += 1;
                    cur.push(ch);
                }
                ')' | ']' => {
                    depth -= 1;
                    cur.push(ch);
                }
                _ if depth > 0 => cur.push(ch),
                ' ' | '\t' | '\n' => {
                    // Пробел сразу после hex-экранирования — ограничитель
                    // кода, а не комбинатор: `.css\\0032 p` — это ОДИН
                    // класс `css2p`, unescape ограничитель поглотит.
                    if ends_with_open_escape(&cur) {
                        cur.push(' ');
                        continue;
                    }
                    if !cur.is_empty() {
                        tokens.push(Ok(std::mem::take(&mut cur)));
                    }
                    tokens.push(Err(0));
                }
                '>' | '+' | '~' => {
                    if !cur.is_empty() {
                        tokens.push(Ok(std::mem::take(&mut cur)));
                    }
                    tokens.push(Err(match ch {
                        '>' => 1,
                        '+' => 2,
                        _ => 3,
                    }));
                }
                _ => cur.push(ch),
            }
        }
        if !cur.is_empty() {
            tokens.push(Ok(cur));
        }
        let mut compounds: Vec<String> = vec![];
        let mut combs: Vec<u8> = vec![];
        let mut pending: Option<u8> = None;
        for t in tokens {
            match t {
                Err(k) => {
                    // Пробелы вокруг знакового комбинатора — не «потомок»:
                    // знак сильнее.
                    pending = Some(pending.unwrap_or(0).max(k));
                }
                Ok(c) => {
                    if let Some(k) = pending.take() {
                        if compounds.is_empty() {
                            // Комбинатор до первой части — мусор.
                            if k > 0 {
                                return None;
                            }
                        } else {
                            combs.push(k);
                        }
                    }
                    compounds.push(c);
                }
            }
        }
        if compounds.is_empty() || combs.len() + 1 != compounds.len() {
            return None;
        }
        // Сборка слева направо: у `.a > .b + .c` предметом остаётся `.c`,
        // его сосед — `.b`, а предок соседа — `.a`.
        let mut sel = Selector::parse_compound(&compounds[0], cx)?;
        for (comp, comb) in compounds[1..].iter().zip(&combs) {
            // A pseudo-element must end the complex selector (Selectors §3.1).
            if sel.has_pseudo_element() {
                return None;
            }
            let mut next = Selector::parse_compound(comp, cx)?;
            match comb {
                0 => next.ancestor = Some(Box::new((sel, false))),
                1 => next.ancestor = Some(Box::new((sel, true))),
                2 => next.prev = Some(Box::new((sel, true))),
                _ => next.prev = Some(Box::new((sel, false))),
            }
            sel = next;
        }
        Some(sel)
    }
}
