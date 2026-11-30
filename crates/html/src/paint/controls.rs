//! Элементы форм: поля, флажки, переключатели, списки выбора.
//!
//! Важная оговорка вперёд: это **отрисовка, а не поведение**. Поле показывает
//! своё значение, флажок — своё состояние, но ввод и переключение приходят от
//! приложения, а не от документа. Причина проста: у нас нет и не может быть
//! исполнения скриптов, а без него форма всё равно никуда не отправится.
//!
//! Зачем тогда рисовать. Формы встречаются в разметке постоянно — настройки,
//! фильтры, макеты интерфейса от модели. Пустое место вместо поля выглядит
//! поломкой; нарисованное поле честно показывает задуманный вид.

use crate::values::ValueCx;
mod indicators;
use indicators::color_swatch;
use indicators::progress;
use indicators::range;

mod choice;
use crate::style::ua::forms as metrics;
mod textarea;
use textarea::textarea;
mod options;
mod text_value;
use choice::select;
use choice::toggle;

use crate::dom::Element;
use crate::paint::apply::apply;
use crate::style::computed::{BoxStyle, Computed};
use gpui::{AnyElement, IntoElement, ParentElement, SharedString, Styled, div, px};

use crate::style::values::value::{Len, SystemColor, system_color};

/// Native controls share the replaced-content natural measurement mechanism.
fn control(paint: gpui::Div, natural: [f32; 2]) -> AnyElement {
    crate::layout::replaced::natural_control(paint, gpui::size(px(natural[0]), px(natural[1])))
}

fn native_color(style: &Computed, role: SystemColor) -> gpui::Hsla {
    system_color(role, style.reset_cascade.dark_color_scheme).to_hsla()
}

/// Отрисовать элемент формы. `None` — тег не относится к формам.
pub fn element(
    e: &Element,
    style: &BoxStyle,
    opts: &crate::layout::options::RenderOpts,
) -> Option<AnyElement> {
    let vcx = opts.cx.vcx();
    match e.tag.as_str() {
        "input" => Some(input(e, style, opts)),
        "textarea" => Some(textarea(e, style, opts)),
        "select" => Some(select(e, style, vcx)),
        "progress" => Some(progress(e, style, vcx)),
        "meter" => Some(progress(e, style, vcx)),
        _ => None,
    }
}

fn kind(e: &Element) -> String {
    e.attr("type").unwrap_or("text").to_ascii_lowercase()
}

fn input(e: &Element, style: &BoxStyle, opts: &crate::layout::options::RenderOpts) -> AnyElement {
    let vcx = opts.cx.vcx();
    let kind = kind(e);
    // `appearance: none` (css-ui-4 §7.2): a checkbox, radio, range or colour
    // control loses its native widget and is a primitive box painted from its
    // CSS alone, with generated children in ordinary flow, no UA size (Blink
    // `LayoutTheme::AdjustStyle` skips the theme part for `none`).
    if style.appearance_none() && matches!(kind.as_str(), "checkbox" | "radio" | "range" | "color")
    {
        return apply(div(), style, vcx)
            .children(opts.cx.contracts.build.blocks(&e.children, style, opts))
            .into_any_element();
    }
    match kind.as_str() {
        "checkbox" => toggle(e, style, false, vcx),
        "radio" => toggle(e, style, true, vcx),
        "button" | "submit" | "reset" => button_like(e, style, vcx),
        "range" => range(e, style, vcx),
        "color" => color_swatch(e, style, vcx),
        "hidden" => div().into_any_element(),
        _ => text_field(e, style, vcx),
    }
}

/// Текстовое поле: значение, иначе подсказка приглушённым цветом.
fn text_field(e: &Element, style: &BoxStyle, vcx: ValueCx<'_>) -> AnyElement {
    let used = metrics::text_style(style, vcx);
    let style = &used;
    let (text, muted) = match (e.attr("value"), e.attr("placeholder")) {
        (Some(v), _) if !v.is_empty() => (text_value::displayed(&kind(e), v), false),
        (_, Some(p)) => (p.to_string(), true),
        _ => (String::new(), true),
    };
    // `caret-color` видна только в поле с фокусом — рисуем её ровно там,
    // где фокус объявлен разметкой, иначе каретка стояла бы в каждом поле.
    let caret = e.attr("autofocus").is_some().then(|| {
        div().w(px(1.)).h(px(14.)).ml(px(1.)).bg(style
            .used_caret_color()
            .map(|c| c.to_hsla())
            .unwrap_or_else(|| native_color(style, SystemColor::FieldText)))
    });
    field_box(e, style, vcx)
        .child(
            div()
                .when_muted(muted, style)
                .child(SharedString::from(text))
                .into_any_element(),
        )
        .children(caret)
        .into_any_element()
}

/// `<input type="button">` — значение лежит в атрибуте, а не в детях.
fn button_like(e: &Element, style: &BoxStyle, vcx: ValueCx<'_>) -> AnyElement {
    if style.reset_context.appearance == Some(crate::style::computed::Appearance::Base) {
        return apply(div(), style, vcx)
            .child(SharedString::from(e.attr("value").unwrap_or("").to_owned()))
            .into_any_element();
    }
    apply(div(), style, vcx)
        .px(px(10.))
        .py(px(4.))
        .rounded(px(4.))
        .bg(native_color(style, SystemColor::ButtonFace))
        .border_1()
        .border_color(native_color(style, SystemColor::ButtonBorder))
        .child(SharedString::from(
            e.attr("value").unwrap_or("Кнопка").to_string(),
        ))
        .into_any_element()
}

/// Общая рамка поля ввода.
/// Общая рамка поля ввода.
///
/// Умолчания ставятся ТОЛЬКО там, где документ ничего не сказал: раньше они
/// шли безусловно и затирали фон, рамку, скругление и отступы из CSS.
fn field_box(e: &Element, style: &BoxStyle, vcx: ValueCx<'_>) -> gpui::Div {
    let mut base = apply(div(), style, vcx);
    if e.source_key() != 0
        && style.inh.ui.pointer_events_none != Some(true)
        && style.inh.ui.hidden != Some(true)
    {
        base = base.hit_key(
            e.source_key(),
            crate::interactive::hitbox::box_cursor(style, vcx),
        );
    }
    if style.reset_context.appearance == Some(crate::style::computed::Appearance::Base) {
        return base;
    }
    let mut d = base.flex().items_center().min_h(px(24.));
    // Служебная заливка поля — только когда автор о фоне НЕ говорил:
    // `background: linear-gradient(...)` сбрасывает цвет в прозрачный, и
    // заливка поверх него закрашивала бы страницу под полем.
    if !style.reset_background.bg_explicit
        && style.reset_background.background.is_none()
        && style.reset_background.gradient.is_none()
    {
        d = d.bg(native_color(style, SystemColor::Field));
    }
    // «Автор ничего не сказал» — это когда не заданы НИ толщина, НИ рисунок.
    // По `borders()` отличить нельзя: он гасит толщину без рисунка, и
    // `border: none` выглядел бы как отсутствие правила — умолчание UA
    // возвращало рамку обратно.
    if style.reset_border.border_width.top.is_none()
        && style.reset_border.border_visible[0].is_none()
    {
        d = d.border_1();
    }
    let b = style.borders();
    let has_border = [b.top, b.right, b.bottom, b.left]
        .iter()
        .any(|w| !matches!(w, None | Some(Len::Px(0.0))));
    if !style.border_color_declared() && !has_border {
        d = d.border_color(native_color(style, SystemColor::ButtonBorder));
    }
    // The rounded native look is part of `appearance: auto`; an author
    // border or background replaces it with a plain CSS box (CSS UI 4
    // section 7.2, HTML rendering section 15.5), so its corners stay square.
    let author_box = style.reset_border.border_width.top.is_some()
        || style.reset_border.border_visible[0].is_some()
        || style.reset_background.bg_explicit
        || style.reset_background.background.is_some();
    if style.reset_border.radius.tl.is_none() && !author_box {
        d = d.rounded(px(4.));
    }
    if style.reset_box_layout.padding.left.is_none() {
        d = d.px(px(8.));
    }
    if style.reset_box_layout.padding.top.is_none() {
        d = d.py(px(4.));
    }
    d
}

/// Приглушить текст подсказки — иначе она неотличима от введённого значения.
trait Muted {
    fn when_muted(self, muted: bool, style: &Computed) -> Self;
}

impl Muted for gpui::Div {
    fn when_muted(self, muted: bool, style: &Computed) -> Self {
        if muted {
            self.text_color(native_color(style, SystemColor::GrayText))
        } else {
            self
        }
    }
}

/// Авторский цвет акцента формы, общий для выбора и индикаторов.
pub(super) fn control_accent(style: &BoxStyle) -> Option<crate::style::values::value::Color> {
    style.used_accent_color()
}
