//! The colours of the ring, by theme and by what it says.

pub(super) type Rgb = [f32; 3];

/// Of one state: blue while the program starts, green once it is ready.
pub(super) struct Shade {
    /// The ground of the window and the three clouds on it.
    pub(super) ground: Rgb,
    pub(super) clouds: [Rgb; 3],
    /// The light that falls from the ring, wide and close.
    pub(super) halo: Rgb,
    pub(super) near: Rgb,
    /// Where the arc ends, and the arc from its edge to its middle.
    pub(super) side: Rgb,
    pub(super) glow: Rgb,
    pub(super) core: Rgb,
    pub(super) smoke: [Rgb; 2],
}

pub(super) struct Shades {
    pub(super) loads: Shade,
    pub(super) ready: Shade,
    pub(super) disc: Rgb,
    pub(super) ink: Rgb,
    pub(super) detail: Rgb,
    /// On a dark disc the haze is light and only adds to what is below; on a
    /// light one it is a thin veil of a dark colour. Either way words stay clear.
    pub(super) adds: bool,
}

pub(super) static DARK: Shades = Shades {
    loads: Shade {
        ground: [21., 32., 54.],
        clouds: [[58., 124., 188.], [56., 70., 118.], [78., 76., 112.]],
        halo: [44., 92., 150.],
        near: [44., 110., 176.],
        side: [96., 164., 226.],
        glow: [120., 200., 250.],
        core: [246., 253., 255.],
        smoke: [[62., 92., 126.], [74., 34., 62.]],
    },
    ready: Shade {
        ground: [14., 42., 36.],
        clouds: [[36., 134., 86.], [30., 84., 70.], [44., 98., 74.]],
        halo: [30., 112., 72.],
        near: [24., 130., 84.],
        side: [70., 214., 146.],
        glow: [96., 240., 176.],
        core: [240., 255., 248.],
        smoke: [[44., 104., 78.], [24., 62., 46.]],
    },
    disc: [9., 11., 24.],
    ink: [242., 247., 252.],
    detail: [164., 178., 198.],
    adds: true,
};

pub(super) static LIGHT: Shades = Shades {
    loads: Shade {
        ground: [226., 234., 246.],
        clouds: [[168., 206., 246.], [204., 208., 240.], [226., 216., 236.]],
        halo: [150., 194., 242.],
        near: [150., 204., 250.],
        side: [96., 168., 242.],
        glow: [92., 172., 250.],
        core: [30., 126., 238.],
        smoke: [[60., 124., 216.], [150., 84., 190.]],
    },
    ready: Shade {
        ground: [224., 242., 232.],
        clouds: [[160., 226., 190.], [200., 230., 214.], [214., 234., 216.]],
        halo: [140., 214., 174.],
        near: [140., 222., 178.],
        side: [84., 200., 140.],
        glow: [80., 204., 142.],
        core: [22., 160., 92.],
        smoke: [[40., 168., 104.], [70., 150., 130.]],
    },
    disc: [250., 252., 255.],
    ink: [28., 36., 52.],
    detail: [92., 104., 124.],
    adds: false,
};
