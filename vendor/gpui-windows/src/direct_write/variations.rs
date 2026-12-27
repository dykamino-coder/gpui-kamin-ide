//! KaminIDE patch: an instance of a variable font at given axis values
//! (css-fonts-4 section 7.2: `font-variation-settings`, `font-optical-sizing`
//! and a weight between the named ones).
//!
//! The text layout matches fonts by family, weight, style and stretch over the
//! named instances of a collection, so it cannot ask for an arbitrary point of
//! the design space. The instance goes into a collection of its own under the
//! properties the layout asks for, as the face picked by the CSS weight does
//! (`css_weight`).

use super::*;

/// The largest number of axes read from a face; a font has a handful.
const MAX_AXES: usize = 64;

pub(super) struct Instance {
    pub(super) face: IDWriteFontFace3,
    pub(super) collection: IDWriteFontCollection1,
    pub(super) weight: DWRITE_FONT_WEIGHT,
}

/// `face` at `wanted`, each value held inside the range of its axis. None when
/// the font has none of the axes, or `face` is already that instance.
pub(super) fn instance(
    factory: &IDWriteFactory5,
    face: &IDWriteFontFace3,
    family: &HSTRING,
    wanted: &FontVariations,
) -> Option<Instance> {
    if wanted.is_empty() {
        return None;
    }
    let source: IDWriteFontFace5 = face.cast().ok()?;
    if !unsafe { source.HasVariations() }.as_bool() {
        return None;
    }
    let values = values(&source, wanted)?;
    unsafe {
        let resource = source.GetFontResource().log_err()?;
        let reference = resource
            .CreateFontFaceReference(face.GetSimulations(), &values)
            .log_err()?;
        let face: IDWriteFontFace3 = reference.CreateFontFace().log_err()?.cast().log_err()?;
        let builder: IDWriteFontSetBuilder =
            factory.CreateFontSetBuilder().log_err()?.cast().log_err()?;
        let (weight, stretch, style) = (face.GetWeight(), face.GetStretch(), face.GetStyle());
        let [weight_h, stretch_h, style_h] =
            [weight.0, stretch.0, style.0].map(|value| HSTRING::from(value.to_string()));
        let locale = w!("en-us");
        let property = |id, value: &HSTRING| DWRITE_FONT_PROPERTY {
            propertyId: id,
            propertyValue: PCWSTR(value.as_ptr()),
            localeName: locale,
        };
        let properties = [
            property(
                DWRITE_FONT_PROPERTY_ID_WEIGHT_STRETCH_STYLE_FAMILY_NAME,
                family,
            ),
            property(DWRITE_FONT_PROPERTY_ID_WEIGHT, &weight_h),
            property(DWRITE_FONT_PROPERTY_ID_STRETCH, &stretch_h),
            property(DWRITE_FONT_PROPERTY_ID_STYLE, &style_h),
        ];
        let reference: IDWriteFontFaceReference = reference.cast().log_err()?;
        builder
            .AddFontFaceReference(&reference, &properties)
            .log_err()?;
        let set = builder.CreateFontSet().log_err()?;
        let collection = factory.CreateFontCollectionFromFontSet(&set).log_err()?;
        Some(Instance {
            face,
            collection,
            weight,
        })
    }
}

/// The axis values of `face` with `wanted` in place of its own; none when
/// nothing changes.
fn values(face: &IDWriteFontFace5, wanted: &FontVariations) -> Option<Vec<DWRITE_FONT_AXIS_VALUE>> {
    unsafe {
        let count = (face.GetFontAxisValueCount() as usize).min(MAX_AXES);
        let mut values = vec![DWRITE_FONT_AXIS_VALUE::default(); count];
        face.GetFontAxisValues(&mut values).log_err()?;
        let resource = face.GetFontResource().log_err()?;
        let mut ranges =
            vec![DWRITE_FONT_AXIS_RANGE::default(); resource.GetFontAxisCount() as usize];
        resource.GetFontAxisRanges(&mut ranges).log_err()?;
        let mut changed = false;
        for (tag, value) in wanted.iter() {
            let tag = DWRITE_FONT_AXIS_TAG(u32::from_le_bytes(*tag));
            let Some(range) = ranges
                .iter()
                .find(|r| r.axisTag == tag && r.minValue < r.maxValue)
            else {
                continue;
            };
            let value = value.clamp(range.minValue, range.maxValue);
            if let Some(own) = values.iter_mut().find(|v| v.axisTag == tag) {
                changed |= own.value != value;
                own.value = value;
            }
        }
        changed.then_some(values)
    }
}

/// The axis values of `face` as a part of the key of its glyph ids.
pub(super) fn key(face: &IDWriteFontFace3) -> String {
    let Ok(face) = face.cast::<IDWriteFontFace5>() else {
        return String::new();
    };
    let count = (unsafe { face.GetFontAxisValueCount() } as usize).min(MAX_AXES);
    let mut values = vec![DWRITE_FONT_AXIS_VALUE::default(); count];
    if unsafe { face.GetFontAxisValues(&mut values) }.is_err() {
        return String::new();
    }
    values
        .iter()
        .map(|v| format!(" {:x}={}", v.axisTag.0, v.value))
        .collect()
}

impl DirectWriteState {
    /// The font of `runs` whose face `face` is: the layout may serve another
    /// object for the instance it was given.
    pub(super) fn instance_of(&self, runs: &[FontRun], face: &IDWriteFontFace3) -> Option<FontId> {
        let face: IDWriteFontFace5 = face.cast().ok()?;
        if !unsafe { face.HasVariations() }.as_bool() {
            return None;
        }
        runs.iter().map(|run| run.font_id).find(|id| {
            let own = &self.fonts[id.0].font_face;
            unsafe { face.Equals(own) }.as_bool()
        })
    }
}

#[cfg(test)]
mod tests;
