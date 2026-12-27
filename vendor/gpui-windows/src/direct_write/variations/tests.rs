//! Instances of the variable fonts Windows ships.

use super::super::DirectWriteTextSystem;
use anyhow::Result;
use gpui::{Font, FontId, FontRun, FontStretch, FontVariations, PlatformTextSystem, font, px};

fn width(system: &DirectWriteTextSystem, font: &Font, size: f32) -> Result<(FontId, f32)> {
    let id = system.font_id(font)?;
    let text = "Handgloves";
    let run = FontRun {
        len: text.len(),
        font_id: id,
        font_size: px(size),
        break_ligatures: false,
    };
    let line = system.layout_line(text, px(size), &[run]);
    assert!(line.runs.iter().all(|run| run.font_id == id), "{font:?}");
    Ok((id, line.width.as_f32()))
}

fn varied(family: &'static str, axes: &[([u8; 4], f32)]) -> Font {
    Font {
        variations: FontVariations::new(axes.iter().copied()),
        ..font(family)
    }
}

#[test]
fn a_width_between_the_named_ones_has_its_own_advances() -> Result<()> {
    let system = DirectWriteTextSystem::new(None)?;
    let at = |wdth: f32| width(&system, &varied("Bahnschrift", &[(*b"wdth", wdth)]), 40.);
    let (narrow, between, normal) = (at(75.)?.1, at(80.)?.1, at(100.)?.1);
    assert!(
        narrow < between && between < normal,
        "{narrow} {between} {normal}"
    );
    let named = Font {
        stretch: FontStretch::Condensed,
        ..font("Bahnschrift")
    };
    assert!((width(&system, &named, 40.)?.1 - narrow).abs() < 0.01);
    assert_eq!(normal, width(&system, &font("Bahnschrift"), 40.)?.1);
    Ok(())
}

#[test]
fn an_axis_value_outside_its_range_is_held_at_the_end() -> Result<()> {
    let system = DirectWriteTextSystem::new(None)?;
    let at = |wdth: f32| width(&system, &varied("Bahnschrift", &[(*b"wdth", wdth)]), 40.);
    assert_eq!(at(75.)?.1, at(1.)?.1);
    Ok(())
}

#[test]
fn a_missing_axis_changes_nothing() -> Result<()> {
    let system = DirectWriteTextSystem::new(None)?;
    let plain = width(&system, &font("Bahnschrift"), 40.)?.1;
    let other = width(&system, &varied("Bahnschrift", &[(*b"XXXX", 3.)]), 40.)?.1;
    let fixed = width(&system, &varied("Arial", &[(*b"wght", 700.)]), 40.)?.1;
    assert_eq!(plain, other);
    assert_eq!(fixed, width(&system, &font("Arial"), 40.)?.1);
    Ok(())
}

#[test]
fn two_instances_in_one_line_keep_their_own_fonts() -> Result<()> {
    let system = DirectWriteTextSystem::new(None)?;
    let light = system.font_id(&varied("Bahnschrift", &[(*b"wght", 350.)]))?;
    let heavy = system.font_id(&varied("Bahnschrift", &[(*b"wght", 650.)]))?;
    assert_ne!(light, heavy);
    let runs = [light, heavy].map(|font_id| FontRun {
        len: 4,
        font_id,
        font_size: px(40.),
        break_ligatures: false,
    });
    let line = system.layout_line("HandHand", px(40.), &runs);
    let ids: Vec<_> = line.runs.iter().map(|run| run.font_id).collect();
    assert_eq!(ids, [light, heavy]);
    Ok(())
}
