//! Natural ratio of a replaced element on its layout holder.

use super::*;
use crate::style::computed::Computed;
use gpui::{DefiniteLength, div, px};

#[test]
fn natural_ratio_translates_padded_border_box_percentage_and_bound() {
    let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
    let vcx = doc.values();
    let mut style = BoxStyle::from(Computed {
        reset_box_layout: crate::style::computed::StyleGroup::new(
            crate::style::computed::ResetBoxLayout {
                height: Some(Len::Pct(1.0)),
                max_height: Some(Len::Px(100.0)),
                ..Default::default()
            },
        ),
        reset_border: crate::style::computed::StyleGroup::new(
            crate::style::computed::ResetBorder {
                border_box: Some(true),
                ..Default::default()
            },
        ),
        ..Computed::default()
    });
    style.cb_height_def = true;
    style.reset_box_layout.padding.left = Some(Len::Px(10.0));
    style.reset_box_layout.padding.right = Some(Len::Px(10.0));
    style.reset_box_layout.padding.top = Some(Len::Px(10.0));
    style.reset_box_layout.padding.bottom = Some(Len::Px(10.0));
    let mut holder = crate::paint::apply::apply(div(), &style, vcx);
    assert!(!apply(&mut holder, &style, Some(113.0 / 120.0), false, vcx));
    assert_eq!(holder.style().content_box, Some(true));
    assert_eq!(
        holder.style().size.height,
        Some(DefiniteLength::Calc(-20.0, 1.0).into())
    );
    assert_eq!(holder.style().max_size.height, Some(px(80.0).into()));
    assert_eq!(holder.style().aspect_ratio, Some(113.0 / 120.0));
}

#[test]
fn natural_content_box_keeps_content_box_bounds() {
    let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
    let vcx = doc.values();
    let mut style = BoxStyle::from(Computed {
        reset_box_layout: crate::style::computed::StyleGroup::new(
            crate::style::computed::ResetBoxLayout {
                height: Some(Len::Pct(1.0)),
                max_height: Some(Len::Px(100.0)),
                ..Default::default()
            },
        ),
        ..Computed::default()
    });
    style.cb_height_def = true;
    style.reset_box_layout.padding.top = Some(Len::Px(7.0));
    style.reset_box_layout.padding.bottom = Some(Len::Px(7.0));
    // A percentage size already switches `apply` to the native content
    // box (`layout::native_box::native_content_box`), so padding is not
    // folded into the bounds there and the holder keeps them.
    let mut holder = crate::paint::apply::apply(div(), &style, vcx);
    assert_eq!(holder.style().content_box, Some(true));
    assert_eq!(holder.style().max_size.height, Some(px(100.0).into()));
    assert!(!apply(&mut holder, &style, Some(113.0 / 120.0), false, vcx));
    assert_eq!(holder.style().max_size.height, Some(px(100.0).into()));
    assert_eq!(holder.style().content_box, Some(true));
}
#[test]
fn unresolved_percentage_block_bounds_remain_unresolved() {
    let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
    let vcx = doc.values();
    let style = Computed {
        reset_box_layout: crate::style::computed::StyleGroup::new(
            crate::style::computed::ResetBoxLayout {
                width: Some(Len::Pct(1.0)),
                max_height: Some(Len::Pct(0.5)),
                ..Default::default()
            },
        ),
        ..Computed::default()
    };
    let mut holder = crate::paint::apply::apply(div(), &BoxStyle::from(style.clone()), vcx);
    assert_eq!(holder.style().max_size.height, None);
    assert!(!apply(
        &mut holder,
        &BoxStyle::from(style),
        Some(113.0 / 120.0),
        false,
        vcx
    ));
    assert_eq!(holder.style().max_size.height, None);
    assert_eq!(holder.style().size.height, None);
    assert_eq!(holder.style().aspect_ratio, Some(113.0 / 120.0));
}
