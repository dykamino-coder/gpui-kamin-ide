//! Сбор аргументов :has() в прежнем порядке: псевдоклассы, предок, сосед.
//! Вложенный :has() — синтаксическая ошибка; отказ worklist — отдельный Result.

use super::HasArg;
use crate::budget::admission::{Admission, Buffer, Error};
use crate::style::css::{Prepared, Selector};
use std::rc::Rc;

enum Task {
    Selector(Selector),
    Pseudo(String, Option<Rc<Prepared>>),
}

pub fn retain_valid_rules(
    admission: &Admission,
    rules: &mut Vec<crate::style::css::Rule>,
    out: &mut Vec<HasArg>,
) -> Result<(), Error> {
    let mut failure = None;
    rules.retain(|rule| {
        if failure.is_some() {
            return false;
        }
        match collect_has_args(admission, &rule.sel, out) {
            Ok(valid) => valid,
            Err(error) => {
                failure = Some(error);
                false
            }
        }
    });
    failure.map_or(Ok(()), Err)
}

pub fn collect_has_args(
    admission: &Admission,
    sel: &Selector,
    out: &mut Vec<HasArg>,
) -> Result<bool, Error> {
    let mut stack = Buffer::default();
    stack.push(Task::Selector(sel.clone()), admission)?;
    while let Some(task) = stack.pop() {
        admission.work(1)?;
        match task {
            Task::Selector(mut sel) => {
                if let Some(prev) = sel.prev.take() {
                    stack.push(Task::Selector(prev.0), admission)?;
                }
                if let Some(ancestor) = sel.ancestor.take() {
                    stack.push(Task::Selector(ancestor.0), admission)?;
                }
                for pseudo in sel.pseudo.iter().chain(&sel.also).rev() {
                    let prepared = sel.arguments.iter().find(|p| p.raw == *pseudo).cloned();
                    stack.push(Task::Pseudo(pseudo.clone(), prepared), admission)?;
                }
            }
            Task::Pseudo(pseudo, prepared) => {
                let Some((name, arg)) = pseudo.split_once('(') else {
                    continue;
                };
                let Some(arg) = arg.strip_suffix(')') else {
                    continue;
                };
                if name == "has" {
                    if arg.to_ascii_lowercase().contains("has(") {
                        return Ok(false);
                    }
                    let parsed = prepared
                        .as_deref()
                        .and_then(|p| super::prepared_arg(arg, p));
                    let Some(parsed) = parsed else {
                        return Ok(false);
                    };
                    admission.work(out.len())?;
                    if !out.iter().any(|a| a.id == parsed.id) {
                        out.push(parsed);
                    }
                    continue;
                }
                let list = prepared.map_or_else(Vec::new, |p| p.list.clone());
                for sel in list.into_iter().rev() {
                    stack.push(Task::Selector(sel), admission)?;
                }
            }
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compound_then_ancestor_then_previous_and_nested_lists_keep_order() {
        let mut selector = Selector::parse(":has(.own)").unwrap();
        selector.ancestor = Some(Box::new((
            Selector::parse(":is(:has(.a),:has(.b))").unwrap(),
            false,
        )));
        selector.prev = Some(Box::new((Selector::parse(":has(.prev)").unwrap(), false)));
        let mut out = Vec::new();
        assert!(collect_has_args(&Admission::default(), &selector, &mut out).unwrap());
        assert_eq!(
            out.iter().map(|a| a.id).collect::<Vec<_>>(),
            [".own", ".a", ".b", ".prev"].map(super::super::has_id)
        );
    }
}
