//! Computed::apply_effects, продолжение цепочки: animation*, transition*, resize, filter, contain.
//! Ветви в исходном порядке; не совпавший ключ уходит в apply_effects_containment.

use super::*;
use crate::style::animation::easing::Easing;
use crate::style::animation::transition_properties::TransitionProperties;
use crate::style::computed::TransitionTiming;
use crate::values::ValueCx;
mod animation_props;

impl Computed {
    pub(super) fn apply_effects_timing(
        &mut self,
        key: &str,
        v: &str,
        hit: &mut bool,
        vcx: ValueCx<'_>,
    ) {
        match key {
            // --- Время --------------------------------------------------------
            "animation"
            | "animation-name"
            | "animation-duration"
            | "animation-iteration-count"
            | "animation-direction"
            | "animation-delay"
            | "animation-play-state" => {
                self.apply_animation(key, v);
            }
            "animation-timing-function" => {
                if let Some(easing) = crate::style::animation::easing::Easing::parse(v) {
                    self.accept_declaration();
                    self.reset_context.animation_easing = Some(easing);
                }
            }
            "animation-fill-mode" => self.apply_animation(key, v),
            "transition" => {
                self.reset_context.transition = parsed_value!(self, transition_value(v));
            }
            "transition-duration"
            | "transition-delay"
            | "transition-timing-function"
            | "transition-property" => {
                let timing = transition_longhand(key, v, self.reset_context.transition);
                self.reset_context.transition = parsed_value!(self, timing.map(Some));
            }
            "resize" => {
                self.reset_box_layout.resize = parsed_value!(
                    self,
                    match v {
                        "both" => Some(Some((true, true))),
                        "horizontal" => Some(Some((true, false))),
                        "vertical" => Some(Some((false, true))),
                        "none" => Some(None),
                        _ => None,
                    }
                );
                if v == "none" {
                    self.accept_declaration();
                }
            }
            "filter" => {
                self.parse_filter(v, vcx);
            }
            "contain" => {
                // Разбор по словам: подстрочный поиск ловил «size» в
                // «inline-size» и не видел paint внутри `content`
                // (css-contain-1 §3.1: strict = size layout paint style,
                // content = layout paint style).
                let words: Vec<_> = v.split_whitespace().collect();
                if words.is_empty()
                    || !words.iter().all(|w| {
                        matches!(
                            *w,
                            "none"
                                | "strict"
                                | "content"
                                | "size"
                                | "inline-size"
                                | "layout"
                                | "paint"
                                | "style"
                        )
                    })
                    || (words.len() > 1
                        && words
                            .iter()
                            .any(|w| matches!(*w, "none" | "strict" | "content")))
                {
                    return;
                }
                let mut bits = (false, false, false, false);
                let mut inline_only = false;
                for w in v.split_whitespace() {
                    match w {
                        // `paint` и `strict` обрезают содержимое по коробке —
                        // это ровно то, что делает скрытое переполнение;
                        // `size` считает коробку ПУСТОЙ: её размер задают
                        // явные свойства и `contain-intrinsic-size`.
                        "size" => bits.0 = true,
                        "inline-size" => inline_only = true,
                        "layout" => bits.1 = true,
                        "paint" => bits.2 = true,
                        "style" => bits.3 = true,
                        "strict" => bits = (true, true, true, true),
                        "content" => {
                            bits.1 = true;
                            bits.2 = true;
                            bits.3 = true;
                        }
                        _ => {}
                    }
                }
                self.accept_declaration();
                self.reset_context.contain_value = Containment {
                    size: bits.0,
                    inline_size: inline_only,
                    layout: bits.1,
                    paint: bits.2,
                    style: bits.3,
                };
                self.refresh_containment();
            }
            _ => self.apply_effects_containment(key, v, hit, vcx),
        }
    }
}

/// The `transition` shorthand: every item valid, the timing of the first
/// kept for the properties of every item (an item without one: `all`;
/// `none`: no transition).
fn transition_value(v: &str) -> Option<Option<TransitionTiming>> {
    if v.is_empty() {
        return None;
    }
    if v == "none" {
        return Some(None);
    }
    let (mut first, mut properties) = (None, TransitionProperties::NONE);
    for item in crate::style::css::split_args(v) {
        let (mut times, mut property, mut easing, mut behavior) = (0, false, false, false);
        let mut timing = TransitionTiming::default();
        let mut named = TransitionProperties::ALL;
        let words = split_outside_parens(item);
        if words.is_empty() {
            return None;
        }
        for token in words {
            if let Some(n) = time_value(&token) {
                match times {
                    0 if n < 0.0 => return None,
                    0 => timing.seconds = n,
                    1 => timing.delay = n,
                    _ => return None,
                }
                times += 1;
            } else if let Some(e) = Easing::parse(&token) {
                if easing {
                    return None;
                }
                (easing, timing.easing) = (true, e);
            } else if matches!(token.as_str(), "normal" | "allow-discrete") {
                if behavior {
                    return None;
                }
                behavior = true;
            } else if token != "none" && crate::style::css::selector_tokens::ident(&token) {
                if property {
                    return None;
                }
                property = true;
                named = TransitionProperties::of_name(&token);
            } else {
                return None;
            }
        }
        properties = properties.union(named);
        first.get_or_insert(timing);
    }
    Some(first.map(|timing| TransitionTiming {
        properties,
        ..timing
    }))
}

/// A timing longhand of `transition`: every item valid, the first one
/// replacing its part of the timing `held` so far.
fn transition_longhand(
    key: &str,
    v: &str,
    held: Option<TransitionTiming>,
) -> Option<TransitionTiming> {
    let items = crate::style::css::split_args(v);
    let mut timing = held.unwrap_or_default();
    if key == "transition-property" {
        timing.properties = transition_properties(v, &items)?;
        return Some(timing);
    }
    for (at, item) in items.iter().enumerate().rev() {
        match key {
            "transition-timing-function" => {
                let e = Easing::parse(item)?;
                if at == 0 {
                    timing.easing = e;
                }
            }
            _ => {
                let n = time_value(item).filter(|n| key == "transition-delay" || *n >= 0.0)?;
                if at == 0 && key == "transition-delay" {
                    timing.delay = n;
                } else if at == 0 {
                    timing.seconds = n;
                }
            }
        }
    }
    (!items.is_empty()).then_some(timing)
}
/// `transition-property`: `none` alone, or a list of property names
/// (css-transitions-1 §2.1).
fn transition_properties(v: &str, items: &[&str]) -> Option<TransitionProperties> {
    if v == "none" {
        return Some(TransitionProperties::NONE);
    }
    let mut properties = TransitionProperties::NONE;
    for item in items {
        if *item == "none" || !crate::style::css::selector_tokens::ident(item) {
            return None;
        }
        properties = properties.union(TransitionProperties::of_name(item));
    }
    (!items.is_empty()).then_some(properties)
}

pub(super) fn time_value(v: &str) -> Option<f32> {
    let n = if let Some(ms) = v.strip_suffix("ms") {
        ms.parse::<f32>().ok()? / 1000.0
    } else {
        v.strip_suffix('s')?.parse::<f32>().ok()?
    };
    n.is_finite().then_some(n)
}
