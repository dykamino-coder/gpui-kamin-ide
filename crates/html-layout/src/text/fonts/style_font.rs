//! Шрифт, который запрашивает вычисленный стиль: семейство (с алиасами `@font-face` и
//! общими запасными), насыщенность, начертание и возможности — в том виде, в каком его
//! запрашивают измерение и шейпинг текста. Внутри сборки документа результат общий для
//! стилей с теми же унаследованными группами (`RunFaces`).

use crate::font_facts::axes::AxisValue;
use crate::layout::cx::run_faces::Role;
use crate::layout::options::RenderOpts;
use crate::style::computed::Computed;
use crate::values::ValueCx;

pub fn measure_font(c: &Computed, opts: &RenderOpts) -> gpui::Font {
    let (base, vcx) = (opts.text.font(), opts.cx.vcx());
    match opts.cx.layout().run_faces.active() {
        // Кегль базы в вывод не входит: в ключе он постоянный.
        Some(memo) => {
            memo.face(Role::Measure, c, &base, 0.0, vcx, || {
                (derive(c, base.clone(), vcx), None)
            })
            .0
        }
        None => derive(c, base, vcx),
    }
}

/// The axis values of a used face as the text system takes them.
pub(crate) fn variations(axes: Option<&[AxisValue]>) -> gpui::FontVariations {
    gpui::FontVariations::new(axes.unwrap_or_default().iter().copied())
}

fn derive(c: &Computed, mut font: gpui::Font, vcx: ValueCx<'_>) -> gpui::Font {
    font.fallbacks = crate::text::fonts::fallbacks::fallbacks(c, font.fallbacks, vcx);
    if let Some(family) = c.inh.font.font_family.as_ref().filter(|f| !f.is_empty()) {
        font.family = crate::text::fonts::alias_for(family, c, vcx)
            .unwrap_or_else(|| family.clone())
            .into();
    } else if c.inh.font.monospace == Some(true) {
        font.family =
            crate::text::metrics::mono_family_for(c.inh.text_flow.lang.as_deref(), vcx).into();
    }
    if let Some(w) = c.inh.font.font_weight {
        font.weight = gpui::FontWeight(w as f32);
    }
    if c.inh.font.italic == Some(true) {
        font.style = gpui::FontStyle::Italic;
    }
    font.features = crate::text::fonts::with_css_weight(&font.features);
    font.variations = variations(vcx.doc.used_face(c).axes.as_deref());
    super::size_adjust::apply(c, &mut font, vcx);
    font
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::state::DocState;
    use crate::style::css::parse_decls;
    use crate::text::metrics::FontContext;

    /// A font of the axes `opsz` 12-14-96, `wdth` 75-100-100 and `wght` 200-400-800.
    const FACE: &str = "AAEAAAABAAAAAAAAZnZhcgAAAAAAAAAcAAAATAABAAAAEAACAAMAFAAAAABvcHN6AAwAAAAOAAAAYAAAAAAAAHdkdGgASwAAAGQAAABkAAAAAAAAd2dodADIAAABkAAAAyAAAAAAAAA=";

    fn axes(descriptors: &str, css: &str) -> Vec<(String, f32)> {
        let fonts = FontContext::default().with_loader(|_| Some("File".to_string()));
        let doc = DocState::new(Default::default());
        fonts.install(&doc.text, doc.values());
        let rule = format!(
            "@font-face {{ font-family: Web; src: url(data:font/ttf;base64,{FACE}); {descriptors} }}"
        );
        crate::text::fonts::load_faces(&rule, &doc.text, doc.values()).unwrap();
        let mut style = Computed::default();
        let decls = parse_decls(&format!("font-family: Web; {css}"));
        style.apply_decls_with_vars(&decls, &Default::default(), doc.values());
        let axes = doc.values().doc.used_face(&style).axes;
        let own = variations(axes.as_deref());
        let named = |tag: &[u8; 4]| String::from_utf8_lossy(tag).into_owned();
        own.iter()
            .map(|(tag, value)| (named(tag), *value))
            .collect()
    }

    fn list(opsz: f32, wdth: f32, wght: f32) -> Vec<(String, f32)> {
        let named = |(tag, value): (&str, f32)| (tag.to_string(), value);
        [("opsz", opsz), ("wdth", wdth), ("wght", wght)]
            .map(named)
            .into()
    }

    #[test]
    fn a_variable_web_font_is_asked_for_the_place_the_style_names() {
        assert_eq!(axes("", "font-size: 40px"), list(40., 100., 400.));
        assert_eq!(
            axes("", "font-size: 40px; font-weight: 550"),
            list(40., 100., 550.)
        );
        assert_eq!(
            axes("", "font-size: 5px; font-stretch: 80%"),
            list(12., 80., 400.)
        );
        let none = "font-size: 40px; font-optical-sizing: none";
        assert_eq!(axes("", none), list(14., 100., 400.));
        let named = "font-size: 40px; font-variation-settings: 'wght' 700, 'opsz' 20";
        assert_eq!(axes("", named), list(20., 100., 700.));
    }

    #[test]
    fn the_descriptors_of_the_rule_limit_the_style() {
        let range = "font-weight: 300 500";
        assert_eq!(axes(range, "font-weight: 900"), list(16., 100., 500.));
        assert_eq!(
            axes("font-weight: auto", "font-weight: 900"),
            list(16., 100., 800.)
        );
    }
}
