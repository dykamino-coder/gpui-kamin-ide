//! `--interest-px N`: what a built frame records past each side of the root
//! scrollport in this run (`kamin_html::why::set_scroll_interest`). A value
//! beyond the document's height bounds a layout pass without culling: every
//! cull reads the content mask, which under the root scroll node is it.

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(super) fn parse(value: &str) -> Result<f32> {
    let px: f32 = value.parse()?;
    if !(1.0..=10_000_000.0).contains(&px) {
        return Err("interest must be 1..10000000 CSS pixels".into());
    }
    Ok(px)
}

#[cfg(test)]
mod tests {
    #[test]
    fn interest_is_a_bounded_positive_length() {
        assert_eq!(super::parse("200000").unwrap(), 200_000.0);
        for value in ["0", "-1", "NaN", "1e9", "x"] {
            assert!(super::parse(value).is_err(), "{value}");
        }
    }
}
