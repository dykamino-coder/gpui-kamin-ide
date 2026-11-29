//! Native anonymous IFCs return their current element and a source-addressed token.
use crate::layout::fragment::flow::inline::Cursor;
use crate::layout::fragment::token::{Error, Space, Token};
use gpui::AnyElement;
use std::rc::Rc;

pub(crate) type InlinePaint =
    Rc<dyn Fn(Space, f32, Option<Token>) -> Result<(AnyElement, Rc<Cursor>), Error>>;
