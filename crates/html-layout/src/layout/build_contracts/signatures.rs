//! Signatures of the child-build operations `ChildBuild` carries.

use super::Layer;
use crate::dom::Element;
use crate::layout::cx::LayoutCx;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::AnyElement;

pub(super) type BuildElement = fn(&Element, &BoxStyle, &RenderOpts) -> AnyElement;
pub(super) type BuildStackElement =
    for<'a> fn(
        &'a mut reblessive::Stk,
        &'a Element,
        &'a BoxStyle,
        &'a RenderOpts,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = AnyElement> + 'a>>;

pub(super) type BuildReplaced = fn(&Element, Option<f32>, &LayoutCx) -> AnyElement;
pub(super) type BuildLayer = fn(Layer<'_>) -> AnyElement;
