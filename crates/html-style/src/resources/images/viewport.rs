//! Конкретная область просмотра SVG-картинки (CSS Images 3 §4.3.2).

use super::root_tag::RootTag;

/// Задать рисунку область просмотра размером с плитку.
///
/// Область просмотра фонового рисунка — это его ПЛИТКА, а не что-то своё:
/// доли внутри рисунка (`height="50%"`, `<rect width="100%">`) считаются от
/// неё. Растеризатор же разбирает разметку как отдельный документ, и рисунок
/// с долевым размером корня не имеет для него размера вовсе — выходил пустой
/// растр, а с ним и пустая страница (вся папка `background-size/vector`).
/// Поэтому свои `width`/`height` корня заменяются размером плитки.
pub fn with_viewport(markup: &str, tile: (f32, f32)) -> String {
    let Some(root) = RootTag::of(markup) else {
        return markup.to_string();
    };
    let mut out = String::with_capacity(markup.len() + 64);
    out.push_str(&markup[..root.name_end]);
    out.push_str(&format!(" width=\"{}\" height=\"{}\"", tile.0, tile.1));
    // Без viewBox содержимое НЕ растёт под новый вьюпорт: рисунок 50x50 в
    // плитке 100x100 занимал четверть, а маска-плитка выходила с прозрачными
    // полосами (mask-repeat-1, mask-size-cover). Свои размеры рута становятся
    // рамкой просмотра — содержимое масштабируется, как в браузере.
    let own = |name| {
        root.attr(name)?
            .trim()
            .trim_end_matches("px")
            .parse::<f32>()
            .ok()
    };
    if root.attr("viewBox").is_none()
        && let (Some(w), Some(h)) = (own("width"), own("height"))
    {
        out.push_str(&format!(" viewBox=\"0 0 {w} {h}\""));
    }
    for (range, name, _) in &root.attrs {
        if !matches!(*name, "width" | "height") {
            out.push(' ');
            out.push_str(&markup[range.clone()]);
        }
    }
    out.push_str(&markup[root.end..]);
    out
}

#[cfg(test)]
mod tests {
    use super::with_viewport;

    /// The icons of Lucide and Feather: the size of the root is replaced, its stroke is not.
    #[test]
    fn a_stroke_width_of_the_root_stays() {
        let icon = "<svg width='24' height='24' fill='none' stroke-width='2'><path d='m6 9 6 6 6-6'/></svg>";
        assert_eq!(
            with_viewport(icon, (48.0, 12.0)),
            "<svg width=\"48\" height=\"12\" viewBox=\"0 0 24 24\" fill='none' stroke-width='2'><path d='m6 9 6 6 6-6'/></svg>"
        );
    }
}
