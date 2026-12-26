//! A math function tree as a function of its percentage basis for layout
//! (`gpui::CalcExpr`): evaluated in place on every use, compared exactly.

use super::super::calc::Val;
use super::super::calc_expression::Node;
use super::super::calc_function::Arguments;

/// A math function tree as a function of its percentage basis, in pixels
/// (the layout's `gpui::CalcExpr`).
#[derive(Debug, PartialEq)]
pub struct MathExpr {
    pub(super) node: Node,
    pub(super) hash: u64,
}

impl Node {
    /// The value of the tree with its percentages of `basis`, walked in place
    /// (no copy of the tree, no allocation): the evaluation `simplified` does
    /// once every leaf is a length. `None`: a node that does not reduce.
    fn value_at(&self, basis: f32) -> Option<Val> {
        match self {
            Node::Value(Val::Len(s)) => {
                let mut s = *s;
                s.fold_percent(basis);
                Some(Val::Len(s))
            }
            Node::Value(v) => Some(*v),
            Node::Binary(op, l, r) => l.value_at(basis)?.binary(*op, r.value_at(basis)?),
            Node::Call(function, args) => {
                let mut arguments = Arguments::new(*function);
                for a in args {
                    arguments.push(a.value_at(basis)?)?;
                }
                arguments.finish()
            }
        }
    }
}

impl gpui::CalcExpr for MathExpr {
    fn eval(&self, basis: f32) -> f32 {
        match self.node.value_at(basis) {
            // Top level: NaN -> 0, ±infinity -> the limit (§10.13).
            Some(Val::Len(sum)) => sum.censored().px,
            _ => 0.0,
        }
    }

    fn hash64(&self) -> u64 {
        self.hash
    }

    fn same(&self, other: &dyn gpui::CalcExpr) -> bool {
        other
            .as_any()
            .downcast_ref::<Self>()
            .is_some_and(|o| o.node == self.node)
    }

    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}
