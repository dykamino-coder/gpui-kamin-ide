//! The colours of the ring, by theme.

pub(super) type Rgb = [f32; 3];

pub(super) struct Shade {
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
    /// The ground of the window and the three clouds on it.
    pub(super) ground: Rgb,
    pub(super) clouds: [Rgb; 3],
    pub(super) ring: Shade,
    pub(super) disc: Rgb,
    pub(super) ink: Rgb,
    pub(super) detail: Rgb,
    /// On a dark disc the haze is light and only adds to what is below; on a
    /// light one it is a thin veil of a dark colour. Either way words stay clear.
    pub(super) adds: bool,
}

pub(super) static DARK: Shades = Shades {
    ground: [21., 32., 54.],
    clouds: [[58., 124., 188.], [56., 70., 118.], [78., 76., 112.]],
    ring: Shade {
        halo: [44., 92., 150.],
        near: [44., 110., 176.],
        side: [96., 164., 226.],
        glow: [120., 200., 250.],
        core: [246., 253., 255.],
        smoke: [[62., 92., 126.], [74., 34., 62.]],
    },
    disc: [9., 11., 24.],
    ink: [242., 247., 252.],
    detail: [164., 178., 198.],
    adds: true,
};

pub(super) static LIGHT: Shades = Shades {
    ground: [226., 234., 246.],
    clouds: [[168., 206., 246.], [204., 208., 240.], [226., 216., 236.]],
    ring: Shade {
        halo: [150., 194., 242.],
        near: [150., 204., 250.],
        side: [96., 168., 242.],
        glow: [92., 172., 250.],
        core: [30., 126., 238.],
        smoke: [[60., 124., 216.], [150., 84., 190.]],
    },
    disc: [250., 252., 255.],
    ink: [28., 36., 52.],
    detail: [92., 104., 124.],
    adds: false,
};
