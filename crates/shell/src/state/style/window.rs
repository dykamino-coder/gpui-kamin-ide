//! What the Style window needs from outside: the colours of the themes of the
//! extensions, pictures of their icons, the photo of the person.

use super::picked;
use super::wear::{read_icons, read_theme};
use crate::backdrop::{Hsv, Kind, Look, Tint, photos, thumbs};
use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::icon_theme::SAMPLE;
use crate::state::model::RootView;
use crate::theme::catalog::sample;
use gpui::Context;

impl RootView {
    pub(crate) fn open_style_window(&mut self) {
        self.show_all_themes(false);
        let style = &self.style;
        let themes: Vec<_> = (style.themes.iter())
            .filter(|theme| !style.samples.contains_key(&theme.id))
            .cloned()
            .collect();
        let packs: Vec<_> = (style.packs.iter())
            .filter(|pack| !pack.path.is_empty() && !style.pack_samples.contains_key(&pack.id))
            .cloned()
            .collect();
        let photo = Some(style.look.own.clone())
            .filter(|path| !path.is_empty() && style.own_photo.is_none());
        if themes.is_empty() && packs.is_empty() && photo.is_none() {
            return;
        }
        let light = self.theme == kamin_theme::ThemeKind::Light;
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let send = |event| tx.try_send(ShellEvent::Style(event)).is_ok();
            if let Some(path) = photo
                && let Some(small) = photos::open(&path).map(|photo| thumbs::of(&photo))
            {
                send(StyleEvent::OwnPhoto(path, small, false));
            }
            for pack in packs {
                if let Ok(icons) = read_icons(&pack.path) {
                    let [folder, files @ ..] = SAMPLE;
                    let paths = (icons
                        .resolve_folder(folder, false, false, light)
                        .into_iter())
                    .chain(files.iter().filter_map(|f| icons.resolve_file(f, light)))
                    .collect();
                    send(StyleEvent::IconsSample(pack.id, paths));
                }
            }
            for theme in themes {
                if let Ok(document) = read_theme(&theme.path) {
                    let palette = crate::theme_sync::palette_of(&document, theme.dark);
                    send(StyleEvent::ThemeSample(theme.id, sample(&palette)));
                }
            }
        });
    }

    pub(crate) fn show_all_themes(&mut self, all: bool) {
        self.style.all = all;
        self.style.find = None;
        self.style.find_sub = None;
        self.style.query.clear();
    }

    /// `keep` is false while the person still moves a slider.
    pub(crate) fn show_picture(&mut self, look: Look, keep: bool) {
        self.style.look = Look {
            own: std::mem::take(&mut self.style.look.own),
            ..look
        };
        let (number, at) = self.style.picked;
        // The field stands where the person left it: a grey has every hue.
        if self.style.look.colours().get(number) != Some(&Tint::from(at)) {
            self.style.picked = picked(&self.style.look, number);
        }
        if keep {
            self.style.look.save();
        }
        use crate::backdrop::Request;
        self.refresh_backdrop(if keep {
            Request::Change
        } else {
            Request::Preview
        });
    }

    pub(crate) fn pick_colour_of(&mut self, number: usize) {
        self.style.picked = picked(&self.style.look, number);
    }

    pub(crate) fn colour_background(&mut self, colour: Hsv, keep: bool) {
        self.style.picked.1 = colour;
        let number = self.style.picked.0;
        let look = self.style.look.coloured(|colours| {
            if let Some(one) = colours.get_mut(number) {
                *one = colour.into();
            }
        });
        self.show_picture(look, keep);
    }

    pub(crate) fn show_through(&mut self, percent: f32, keep: bool) {
        self.style.look.panels = percent;
        crate::backdrop::set_panels(percent);
        kamin_theme::bump_generation();
        if keep {
            self.style.look.save();
        }
    }

    pub(crate) fn own_photo_read(
        &mut self,
        path: String,
        small: std::sync::Arc<gpui::RenderImage>,
        chosen: bool,
        cx: &mut Context<Self>,
    ) {
        if let Some(old) = self.style.own_photo.replace(small) {
            cx.drop_image(old, None);
        }
        if chosen {
            self.style.look.own.clone_from(&path);
            let look = Look {
                kind: Kind::Photo,
                photo: path,
                ..self.style.look.clone()
            };
            self.show_picture(look, true);
        }
    }

    pub(crate) fn ask_own_photo(&mut self, cx: &mut Context<Self>) {
        let answer = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: None,
        });
        let tx = self.tx.clone();
        cx.spawn(async move |_, _| {
            let Ok(Ok(Some(paths))) = answer.await else {
                return;
            };
            let Some(path) = paths.first() else { return };
            let path = path.to_string_lossy().to_string();
            std::thread::spawn(move || match photos::open(&path) {
                Some(photo) => {
                    let event = StyleEvent::OwnPhoto(path, thumbs::of(&photo), true);
                    let _ = tx.try_send(ShellEvent::Style(event));
                }
                None => {
                    let name = crate::file_names::basename_of(&path);
                    let text = format!("“{name}” is not a picture that can be shown");
                    crate::host::rpc::toast(&tx, "error", text);
                }
            });
        })
        .detach();
    }
}
