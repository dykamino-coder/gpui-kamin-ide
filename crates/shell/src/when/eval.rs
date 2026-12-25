//! Вычисление разобранного выражения when.

use crate::bounded_cache::BoundedCache;
use crate::when::lexer::tokenize;
use crate::when::values::{coerce_str, loose_eq, member_of};
use crate::when::{ContextValues, Node, Parser};
use serde_json::Value;
use std::sync::{Arc, LazyLock, Mutex};

fn as_num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => s.parse().unwrap_or(f64::NAN),
        Value::Bool(true) => 1.0,
        Value::Bool(false) | Value::Null => 0.0,
        _ => f64::NAN,
    }
}
fn to_bool(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false))
        && *v != Value::String(String::new())
        && *v != Value::String("false".into())
        && *v != Value::String("0".into())
        && as_num_bool(v)
}
fn as_num_bool(v: &Value) -> bool {
    // 0 (числом) — falsy, как в JS toBool оригинала
    if let Value::Number(n) = v {
        n.as_f64() != Some(0.0)
    } else {
        true
    }
}
fn eval_node(n: &Node, ctx: &ContextValues) -> Value {
    match n {
        Node::Or(l, r) => Value::Bool(to_bool(&eval_node(l, ctx)) || to_bool(&eval_node(r, ctx))),
        Node::And(l, r) => Value::Bool(to_bool(&eval_node(l, ctx)) && to_bool(&eval_node(r, ctx))),
        Node::Not(e) => Value::Bool(!to_bool(&eval_node(e, ctx))),
        Node::Key(name) => ctx.get(name).cloned().unwrap_or(Value::Null),
        Node::Lit(v) => v.clone(),
        Node::Match(l, rx) => Value::Bool(rx.is_match(&coerce_str(&eval_node(l, ctx)))),
        Node::Cmp(op, l, r) => {
            let a = eval_node(l, ctx);
            let b = eval_node(r, ctx);
            Value::Bool(match op.as_str() {
                "==" => loose_eq(&a, &b),
                "!=" => !loose_eq(&a, &b),
                "<" => as_num(&a) < as_num(&b),
                "<=" => as_num(&a) <= as_num(&b),
                ">" => as_num(&a) > as_num(&b),
                ">=" => as_num(&a) >= as_num(&b),
                "in" => member_of(&a, &b),
                _ => false,
            })
        }
    }
}
/// Горячие AST разделяются без глубокого копирования; ошибки тоже кэшируются.
fn compile(expr: &str) -> Option<Arc<Node>> {
    static CACHE: LazyLock<Mutex<BoundedCache<Option<Arc<Node>>>>> =
        LazyLock::new(|| Mutex::new(BoundedCache::new(512, 4096)));
    if let Some(cached) = CACHE.lock().unwrap().get(expr) {
        return cached.clone();
    }
    let ast = tokenize(expr)
        .and_then(|toks| Parser { toks, i: 0 }.parse())
        .map_err(|e| eprintln!("when-clause: failed to parse \"{expr}\": {e}"))
        .ok()
        .map(Arc::new);
    CACHE.lock().unwrap().insert(expr, ast.clone());
    ast
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_hits_share_the_ast() {
        let first = compile("cacheIdentity && editorFocus").unwrap();
        let second = compile("cacheIdentity && editorFocus").unwrap();
        assert!(Arc::ptr_eq(&first, &second));
    }
}
/// Пустое выражение = true (нет условия); битое = false (fail-closed).
pub fn evaluate_when(expr: &str, ctx: &ContextValues) -> bool {
    if expr.trim().is_empty() {
        return true;
    }
    match compile(expr) {
        Some(ast) => to_bool(&eval_node(&ast, ctx)),
        None => false,
    }
}
