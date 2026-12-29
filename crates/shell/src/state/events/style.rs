//! Events of what the program looks like. `state/style` does the work.

use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::icon_theme::Icons;
use crate::root::RootView;
use gpui::Context;

impl RootView {
    pub(crate) fn apply_style(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::Style(event) => self.change_style(event, cx),
            // The dispatcher sends nothing else here.
            _ => {}
        }
    }

    fn change_style(&mut self, event: StyleEvent, cx: &mut Context<Self>) {
        match event {
            StyleEvent::Brightness(choice) => self.choose_brightness(choice, cx),
            StyleEvent::AllThemes(all) => self.show_all_themes(all),
            StyleEvent::Wear(id) => self.choose_theme(&id, cx),
            StyleEvent::WearIcons(id) => self.choose_icons(&id),
            StyleEvent::Themes(list) => self.themes_of_extensions(list, cx),
            StyleEvent::IconPacks(list) => self.icons_of_extensions(list),
            StyleEvent::ThemeRead(id, dark, theme) => self.wear_read(id, dark, theme, cx),
            StyleEvent::IconsRead(id, theme) => self.icons_ready(id, Icons::Theme(theme)),
            StyleEvent::ThemeSample(id, sample) => {
                self.style.samples.insert(id, sample);
            }
            StyleEvent::IconsSample(id, paths) => {
                self.style.pack_samples.insert(id, paths);
            }
            StyleEvent::Picture(look, keep) => self.show_picture(look, keep),
            StyleEvent::Islands(on) => super::super::style::set_islands(on),
            StyleEvent::PictureReady(picture) => {
                if let Some(old) = crate::backdrop::show(picture) {
                    cx.drop_image(old.image, None);
                }
            }
            StyleEvent::InterfaceSize(size, keep) => self.style.size.change(size, keep, cx),
            StyleEvent::Panels(percent, keep) => self.show_through(percent, keep),
            StyleEvent::ColourOf(number) => self.pick_colour_of(number),
            StyleEvent::Colour(colour, keep) => self.colour_background(colour, keep),
            StyleEvent::AskOwnPhoto => self.ask_own_photo(cx),
            StyleEvent::OwnPhoto(path, small, chosen) => {
                self.own_photo_read(path, small, chosen, cx);
            }
        }
    }
}
