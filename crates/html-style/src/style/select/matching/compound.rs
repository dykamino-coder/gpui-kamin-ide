//! Сопоставление составного селектора и цепочки комбинаторов (потомок, ребёнок, соседи).

use super::*;

/// Предок `path[at]` — предмет компаунда `sel` вместе с его соседним
/// комбинатором и цепочкой выше.
///
/// Сосед ПРЕДКА (`div + div span`, Selectors-4 §16.3/§16.4) проверяется по
/// братьям предка, сохранённым в его паспорте (`Ancestor::peers`): у соседа
/// те же предки — `path[..at]`. Прежде такое правило не совпадало никогда
/// (`ch-unit-001`: ширина `div + div span` терялась). Без сохранённых братьев
/// (обход вне `walk`) — честно не совпадает, как раньше.
pub(super) fn ancestor_holds(sel: &Selector, path: &[Ancestor], at: usize) -> bool {
    crate::work::add!(StyleMatchAttempts, 1);
    if !path[at].matching.work(1) {
        return false;
    }
    if path[at].featureless.is_some() {
        return super::featureless::matches_featureless(sel, &path[at]).unwrap_or(false);
    }
    if !matches_ancestor_compound(sel, &path[at]) {
        return false;
    }
    if !ancestor_pseudos_hold(sel, path, at) {
        return false;
    }
    if sel.prev.is_some() {
        let Some((all, pos)) = &path[at].peers else {
            return false;
        };
        // Предок сопоставляется ПОЛНОСТЬЮ, как предмет: псевдоклассы его
        // компаунда (`* ~ :root div` — у корня братьев нет), соседи и цепочка
        // выше; братья предка делят с ним предков `path[..at]`.
        let sibs = Sibs {
            all: &all[..],
            pos: *pos,
            is_elem: true,
            rc: Some(all),
        };
        return matches(sel, &path[at], &path[..at], sibs);
    }
    matches_chain(sel, path, at)
}

/// Продолжение цепочки вверх для `.a .b .c`.
/// `:root` и `:is()`/`:where()` у НЕ-предметного компаунда: прежде они
/// пропускались, и `:root > .x` брал любого родителя (`nesting-basic`
/// test-12), а `:is(.a) .b` — любого предка.
fn ancestor_pseudos_hold(sel: &Selector, path: &[Ancestor], at: usize) -> bool {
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
    sel.pseudo
        .iter()
        .chain(sel.also.iter())
        .all(|p| match sel.pseudo_of(p).1 {
            PseudoKind::Root => node.tag == "html",
            PseudoKind::Empty => node.empty,
            // Состояние ссылки предка (`a:visited span`): то же, что у предмета.
            PseudoKind::Link => node.href.is_some() && !node.visited,
            PseudoKind::Visited => node.href.is_some() && node.visited,
            PseudoKind::Checked => node.checked,
            _ => is_holds(sel, p, node, &path[..at], sibs).unwrap_or(true),
        })
}

fn matches_chain(sel: &Selector, path: &[Ancestor], at: usize) -> bool {
    let Some(anc) = &sel.ancestor else {
        return true;
    };
    let (parent_sel, direct) = (&anc.0, anc.1);
    if direct {
        return at > 0 && ancestor_holds(parent_sel, path, at - 1);
    }
    (0..at).rev().any(|i| ancestor_holds(parent_sel, path, i))
}

/// Компаунд ПРЕДКА: как `matches_compound`, но псевдоклассы действия
/// пользователя на нём не выполняются.
fn matches_ancestor_compound(sel: &Selector, node: &Ancestor) -> bool {
    // Псевдоклассы действия пользователя у НЕ-предметного компаунда
    // (`grid:hover item[style]`): в неподвижном кадре ни наведения, ни
    // нажатия нет (selectors-4 §user-action: «matches while the user
    // designates an element»), а пропуск делал предка всегда наведённым —
    // правило красило всех потомков. Слой наведения строится только для
    // предметного `:hover` (`dom`, `pseudo == "hover"`).
    let user_action = |p: &String| sel.pseudo_of(p).1 == PseudoKind::UserAction;
    if sel.pseudo.iter().chain(&sel.also).any(user_action) {
        return false;
    }
    matches_compound(sel, node)
}

pub(super) fn matches_compound(sel: &Selector, node: &Ancestor) -> bool {
    if node.featureless.is_some() {
        return super::featureless::matches_featureless(sel, node).unwrap_or(false);
    }
    if let Some(t) = &sel.tag
        && !crate::style::css::default_ns::tag_matches(
            t,
            sel.tag_namespace,
            &node.tag,
            node.foreign,
        )
    {
        return false;
    }
    if let Some(id) = &sel.id
        && node.id.as_deref() != Some(id.as_str())
    {
        return false;
    }
    // `:has()` НЕ-предметного компаунда (`div:has(.x) p`): отметка лежит
    // на самом узле - раньше псевдокласс здесь пропускался, и правило
    // красило все `div p` подряд.
    let pseudo = sel.pseudo.as_deref().map(|p| sel.pseudo_of(p));
    if let Some((_, PseudoKind::Has(id))) = pseudo
        && !node.has_marks.contains(&id)
    {
        return false;
    }
    // Структурный псевдокласс НЕ-предметного компаунда
    // (`td:nth-child(2) div`): место предка среди братьев известно из
    // `spot` — без проверки любой `td` подходил под любой номер, и
    // последнее правило перекрашивало все колонки
    // (logical-physical-mapping-001). Нестуктурные (`:hover`) здесь
    // по-прежнему пропускаются, of-форма — тоже: её решает предметный
    // путь по списку братьев, а по одному `spot` она не считается.
    if let Some((prepared, PseudoKind::Structural(position, of_type))) = pseudo
        && !structural_at(position, of_type, prepared, node.spot)
    {
        return false;
    }
    if !sel.attrs.iter().all(|a| {
        if a.name == super::super::has::HAS_SENTINEL {
            return node.matching.is_anchor(&node.key);
        }
        let name_matches = |name: &str| {
            if node.html_attrs {
                name.eq_ignore_ascii_case(&a.name)
            } else {
                name == a.name
            }
        };
        if let Some(attrs) = &node.qualified_attrs {
            attrs.iter().any(|(uri, name, value)| {
                a.namespace_matches(uri) && name_matches(name) && a.matches(Some(value))
            })
        } else {
            a.namespace_matches("")
                && node
                    .attrs
                    .iter()
                    .any(|(name, value)| name_matches(name) && a.matches(Some(value)))
        }
    }) {
        return false;
    }
    sel.classes.iter().all(|c| node.classes.contains(c))
}
