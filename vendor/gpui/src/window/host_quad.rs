//! KaminIDE patch: Хостовый квад хранит геометрию в группе, а fade выбирается после записи содержимого.

use super::{AnimatedOpacity, App, PaintQuad, Window};
use crate::{
    Background, Corners, Hsla, PaintGroup, Quad, Scene,
    scene::{PaintOperation, Primitive},
};
use std::rc::{Rc, Weak};

/// Живое значение группы без удержания элемента или callback рисования.
#[derive(Clone)]
#[doc(hidden)]
pub struct HostQuad {
    opacity: AnimatedOpacity,
    background: Background,
    border: Hsla,
    sampled: Weak<Scene>,
    alpha: f32,
}

impl HostQuad {
    fn apply(&self, quad: &mut Quad, alpha: f32) {
        quad.background = self.background.opacity(alpha);
        quad.border_color = self.border.opacity(alpha);
    }

    fn update(&mut self, group: &mut PaintGroup, alpha: f32) {
        if self.alpha == alpha && self.sampled.ptr_eq(&Rc::downgrade(&group.scene)) {
            return;
        }
        let scene = group.scene_mut();
        for quad in &mut scene.quads {
            self.apply(quad, alpha);
        }
        for command in &mut scene.paint_operations {
            match command {
                PaintOperation::Primitive(Primitive::Quad(quad)) => self.apply(quad, alpha),
                PaintOperation::Dormant(primitive) => {
                    if let Primitive::Quad(quad) = Rc::make_mut(primitive) {
                        self.apply(quad, alpha);
                    }
                }
                _ => {}
            }
        }
        // Reservoir хранит исходные команды. После любого переноса группы
        // новая сцена снова получает абсолютную альфу, без накопления множителя.
        self.sampled = Rc::downgrade(&group.scene);
        self.alpha = alpha;
    }
}

impl Window {
    /// Запросить кадр после изменения живого свойства хоста. Геометрия и состояние
    /// элементов должны оставаться прежними; обычные refresh того же события
    /// по-прежнему инвалидируют их записи.
    #[track_caller]
    pub fn refresh_host_properties(&mut self) {
        let before = self.invalidator.update_count();
        self.refresh();
        self.host_refreshes = self
            .host_refreshes
            .wrapping_add(self.invalidator.update_count().wrapping_sub(before));
    }

    /// Удерживаемый хостовый квад с живой прозрачностью. Сохраняет текущие clip,
    /// transform, scroll node и порядок композиции; fade не уведомляет document view.
    pub fn paint_host_quad(&mut self, quad: PaintQuad, opacity: AnimatedOpacity) {
        self.paint_group(
            quad.bounds,
            Corners::default(),
            0.,
            1.,
            0,
            &[],
            None,
            None,
            |window| window.paint_quad(quad),
        );
        let group = self.next_frame.scene.groups.last_mut().expect("quad group");
        let colors = group.scene.paint_operations.iter().find_map(|op| match op {
            PaintOperation::Primitive(Primitive::Quad(quad)) => {
                Some((quad.background, quad.border_color))
            }
            PaintOperation::Dormant(primitive) => match &**primitive {
                Primitive::Quad(quad) => Some((quad.background, quad.border_color)),
                _ => None,
            },
            _ => None,
        });
        if let Some((background, border)) = colors {
            group.host_quad = Some(HostQuad {
                opacity,
                background,
                border,
                sampled: Weak::new(),
                alpha: 1.,
            });
        }
    }

    pub(super) fn sample_host_quads(&mut self, cx: &App) {
        let mut active = false;
        for group in &mut self.next_frame.scene.groups {
            if let Some(mut host) = group.host_quad.take() {
                let (alpha, moving) = host.opacity.sample(cx);
                active |= moving;
                host.update(group, alpha);
                group.host_quad = Some(host);
            }
        }
        if active {
            // Запись документа уже закрыта. Следующий кадр меняет только host
            // property и не делает notify владельца удерживаемого содержимого.
            self.on_next_frame(|window, _| window.refresh());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[gpui::test]
    fn host_refresh_does_not_hide_another_listener_invalidation(cx: &mut crate::TestAppContext) {
        use crate::{Context, InteractiveElement, IntoElement, Render, Styled, div};
        use std::cell::Cell;
        struct Host(Rc<Cell<bool>>);
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                let content_changed = self.0.clone();
                div().size_full().on_mouse_move(move |_, window, _| {
                    window.refresh_host_properties();
                    if content_changed.get() {
                        window.refresh();
                    }
                })
            }
        }
        let changed = Rc::new(Cell::new(false));
        let (_, vcx) = cx.add_window_view(|_, _| Host(changed.clone()));
        let before = vcx.update(|window, cx| {
            window.draw(cx).clear(cx);
            window.interaction_epoch()
        });
        vcx.simulate_mouse_move(
            crate::point(crate::px(10.), crate::px(10.)),
            None,
            Default::default(),
        );
        assert_eq!(vcx.update(|w, _| w.interaction_epoch()), before);
        changed.set(true);
        vcx.simulate_mouse_move(
            crate::point(crate::px(20.), crate::px(10.)),
            None,
            Default::default(),
        );
        assert!(vcx.update(|w, _| w.interaction_epoch()) > before);
    }

    #[test]
    fn host_alpha_keeps_finished_frames_immutable_and_does_not_accumulate() {
        let mut scene = Scene::default();
        let quad = Quad {
            background: crate::red().into(),
            ..Default::default()
        };
        scene.quads.push(quad);
        scene
            .paint_operations
            .push(PaintOperation::Primitive(Primitive::Quad(quad)));
        let mut group = PaintGroup {
            scene: Rc::new(scene),
            ..Default::default()
        };
        let original = group.scene.clone();
        let mut host = HostQuad {
            opacity: AnimatedOpacity::new(0.45),
            background: quad.background,
            border: quad.border_color,
            sampled: Weak::new(),
            alpha: 1.,
        };
        host.update(&mut group, 0.45);
        assert_eq!(original.quads[0].background.as_solid().unwrap().a, 1.);
        assert_eq!(group.scene.quads[0].background.as_solid().unwrap().a, 0.45);
        let previous = group.scene.clone();
        host.update(&mut group, 0.7);
        assert_eq!(previous.quads[0].background.as_solid().unwrap().a, 0.45);
        assert_eq!(group.scene.quads[0].background.as_solid().unwrap().a, 0.7);
        let settled = group.scene.clone();
        host.update(&mut group, 0.7);
        assert!(Rc::ptr_eq(&settled, &group.scene));
        if let PaintOperation::Primitive(Primitive::Quad(quad)) = &group.scene.paint_operations[0] {
            assert_eq!(quad.background.as_solid().unwrap().a, 0.7);
        } else {
            panic!("retained quad command");
        }
    }
}
