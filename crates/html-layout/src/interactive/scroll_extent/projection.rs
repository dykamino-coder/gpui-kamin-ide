//! Проекция прокрутки с началом у дальнего края (CSS Overflow 3 §2.3: `rtl`, `vertical-rl`)
//! на отрицательные смещения GPUI: по обращённой оси содержимое сдвигается к физическому
//! концу, а геометрия обычного переполнения сохраняется. Не применяется к `fixed` без
//! трансформированного предка и к абсолютам с другим содержащим блоком.

use super::Frame;
use crate::hooks::{IntoHooked, Wrap};
use crate::style::computed::{BoxStyle, Position};
use gpui::{AnyElement, App, Bounds, Pixels, ScrollHandle, Window, point, px};
pub struct Projection {
    handle: ScrollHandle,
    reverse: [bool; 2],
    /// The identity of the projection's scroll follower node.
    token: std::rc::Rc<()>,
}
pub fn projection(frame: Option<&Frame>, parent: u64, c: Option<&BoxStyle>) -> Option<Projection> {
    let frame = frame?;
    if frame.root.get() != Some(parent) || frame.reverse.get() == [false; 2] {
        return None;
    }
    if c.is_some_and(|c| {
        // The native scrollport owns this frame; only its contents follow the projection.
        c.reset_context.scroller
            || c.reset_positioned.position == Some(Position::Fixed) && !c.tree.transform_ancestor
            || c.reset_positioned.position == Some(Position::Absolute) && c.cb_node != parent
    }) {
        return None;
    }
    let handle = frame.handle.borrow().clone()?;
    Some(Projection {
        handle,
        reverse: frame.reverse.get(),
        token: std::rc::Rc::new(()),
    })
}
pub fn project(child: AnyElement, projection: Option<Projection>) -> AnyElement {
    match projection {
        Some(projection) => Projected { child, projection }.hooked(),
        None => child,
    }
}
struct Projected {
    child: AnyElement,
    projection: Projection,
}
impl Wrap for Projected {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let native = self.projection.handle.painted_offset(window.scale_factor());
        let shift = point(
            if self.projection.reverse[0] {
                -native.x * 2.0
            } else {
                px(0.0)
            },
            if self.projection.reverse[1] {
                -native.y * 2.0
            } else {
                px(0.0)
            },
        );
        let child = &mut self.child;
        let reverse = self.projection.reverse;
        let along = std::rc::Rc::new(move |delta: gpui::Point<Pixels>| {
            point(
                if reverse[0] { -delta.x * 2.0 } else { px(0.) },
                if reverse[1] { -delta.y * 2.0 } else { px(0.) },
            )
        });
        let id = gpui::ScrollNodeId::of_token(&self.projection.token);
        window.with_scroll_follower_prepaint(id, Some(&self.projection.handle), along, |window| {
            // The boxes placed in it give their range unshifted (`placed`).
            super::placed::shifted(shift, window, |window| {
                window.with_exact_element_offset(shift, |window| child.prepaint(window, cx))
            })
        });
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let id = gpui::ScrollNodeId::of_token(&self.projection.token);
        window.with_scroll_node_paint(id, |window| self.child.paint(window, cx));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::computed::Computed;
    use crate::{
        interactive::scroll_extent::{Frame, classic},
        layout::table::anon::anon_element,
    };
    #[test]
    fn negative_origin_projection_stays_inside_its_containing_scrollport() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut root = anon_element("div", vec![]);
        root.node_id = 7;
        let frame = Frame::default();
        frame.set_handle(ScrollHandle::default(), 1.0);
        {
            frame.begin(Some(&root));
            let parent = {
                // The scrollport's owner is a scroll container (CSS Overflow 3 §3).
                let mut with_inherited = BoxStyle::from(Computed {
                    reset_box_layout: crate::style::computed::StyleGroup::new(
                        crate::style::computed::ResetBoxLayout {
                            overflow_x: Some(crate::style::computed::Overflow::Hidden),
                            overflow_y: Some(crate::style::computed::Overflow::Hidden),
                            ..Default::default()
                        },
                    ),
                    reset_positioned: crate::style::computed::StyleGroup::new(
                        crate::style::computed::ResetPositioned {
                            position: Some(Position::Relative),
                            ..Default::default()
                        },
                    ),
                    ..Computed::default()
                });
                with_inherited.self_node = 7;
                with_inherited.inh.writing.rtl = Some(true);
                with_inherited
            };
            classic::model(Some(&frame), &root, &parent);
            let absolute = crate::style::cascade::inherit::inherit(
                &parent,
                &Computed {
                    reset_positioned: crate::style::computed::StyleGroup::new(
                        crate::style::computed::ResetPositioned {
                            position: Some(Position::Absolute),
                            ..Default::default()
                        },
                    ),
                    ..Computed::default()
                },
                vcx,
            );
            assert!(projection(Some(&frame), 7, Some(&absolute)).is_some());
            let mut owner = absolute;
            owner.reset_context.scroller = true;
            assert!(projection(Some(&frame), 7, Some(&owner)).is_none());
            let fixed = crate::style::cascade::inherit::inherit(
                &parent,
                &Computed {
                    reset_positioned: crate::style::computed::StyleGroup::new(
                        crate::style::computed::ResetPositioned {
                            position: Some(Position::Fixed),
                            ..Default::default()
                        },
                    ),
                    ..Computed::default()
                },
                vcx,
            );
            assert!(projection(Some(&frame), 7, Some(&fixed)).is_none());
            assert!(projection(Some(&frame), 8, None).is_none());
        }
    }
}
