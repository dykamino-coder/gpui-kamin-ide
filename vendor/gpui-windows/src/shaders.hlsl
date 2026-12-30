#include "alpha_correction.hlsl"

cbuffer GlobalParams: register(b0) {
    float4 gamma_ratios;
    float2 global_viewport_size;
    float grayscale_enhanced_contrast;
    float subpixel_enhanced_contrast;
    uint is_bgr;
    float2 global_origin; // KaminIDE patch: начало локальной цели в координатах кадра
    uint global_pad;
};

cbuffer BatchParams: register(b1) {
    uint batch_start_index;
    uint3 batch_pad;
};

Texture2D<float4> t_sprite: register(t0);
SamplerState s_sprite: register(s0);

struct SubpixelSpriteFragmentOutput {
    float4 foreground : SV_Target0;
    float4 alpha : SV_Target1;
};

struct Bounds {
    float2 origin;
    float2 size;
};

struct Corners {
    float top_left;
    float top_right;
    float bottom_right;
    float bottom_left;
};

struct Edges {
    float top;
    float right;
    float bottom;
    float left;
};

struct Hsla {
    float h;
    float s;
    float l;
    float a;
};

struct LinearColorStop {
    Hsla color;
    float percentage;
};

struct Background {
    // 0u is Solid
    // 1u is LinearGradient
    // 2u is PatternSlash
    // 3u is Checkerboard
    // 4u is RadialGradient (KaminIDE patch)
    uint tag;
    // 0u is sRGB linear color
    // 1u is Oklab color
    uint color_space;
    Hsla solid;
    float gradient_angle_or_pattern_height;
    // KaminIDE patch: до четырёх опорных цветов, см. Background в color.rs.
    LinearColorStop colors[4];
    uint stop_count;
};

struct GradientColor {
  float4 solid;
  float4 color0;
  float4 color1;
};

struct AtlasTextureId {
    uint index;
    uint kind;
};

struct AtlasBounds {
    int2 origin;
    int2 size;
};

struct AtlasTile {
    AtlasTextureId texture_id;
    uint tile_id;
    uint padding;
    AtlasBounds bounds;
};

struct TransformationMatrix {
    float2x2 rotation_scale;
    float2 translation;
};

static const float M_PI_F = 3.141592653f;
static const float3 GRAYSCALE_FACTORS = float3(0.2126f, 0.7152f, 0.0722f);

float4 to_device_position_impl(float2 position) {
    float2 device_position = position / global_viewport_size * float2(2.0, -2.0) + float2(-1.0, 1.0);
    return float4(device_position, 0., 1.);
}

float4 to_device_position(float2 unit_vertex, Bounds bounds) {
    float2 position = unit_vertex * bounds.size + bounds.origin;
    return to_device_position_impl(position);
}

float4 distance_from_clip_rect_impl(float2 position, Bounds clip_bounds) {
    float2 tl = position - clip_bounds.origin;
    float2 br = clip_bounds.origin + clip_bounds.size - position;
    return float4(tl.x, br.x, tl.y, br.y);
}

float4 distance_from_clip_rect(float2 unit_vertex, Bounds bounds, Bounds clip_bounds) {
    float2 position = unit_vertex * bounds.size + bounds.origin;
    return distance_from_clip_rect_impl(position, clip_bounds);
}

float4 distance_from_clip_rect_transformed(float2 unit_vertex, Bounds bounds, Bounds clip_bounds, TransformationMatrix transformation) {
    float2 position = unit_vertex * bounds.size + bounds.origin;
    float2 transformed = mul(position, transformation.rotation_scale) + transformation.translation;
    return distance_from_clip_rect_impl(transformed, clip_bounds);
}

// KaminIDE patch: кривые sRGB шли НАОБОРОТ (показатели 2.2 и 1/2.2 стояли
// местами), и OKLab-градиент выходил вдвое темнее: середина red→lime давала
// (93,33,0) вместо (208,168,0). Кривая — точная, css-color-4 §10.2; вход
// зажимается, иначе `pow` от отрицательного даёт NaN вне охвата.
// Convert linear RGB to sRGB
float3 linear_to_srgb(float3 color) {
    color = saturate(color);
    float3 lo = color * 12.92;
    float3 hi = 1.055 * pow(color, float3(1.0 / 2.4, 1.0 / 2.4, 1.0 / 2.4)) - 0.055;
    return lerp(hi, lo, step(color, float3(0.0031308, 0.0031308, 0.0031308)));
}

// Convert sRGB to linear RGB
float3 srgb_to_linear(float3 color) {
    color = saturate(color);
    float3 lo = color / 12.92;
    float3 hi = pow((color + 0.055) / 1.055, float3(2.4, 2.4, 2.4));
    return lerp(hi, lo, step(color, float3(0.04045, 0.04045, 0.04045)));
}

/// Hsla to linear RGBA conversion.
float4 hsla_to_rgba(Hsla hsla) {
    float h = hsla.h * 6.0; // Now, it's an angle but scaled in [0, 6) range
    float s = hsla.s;
    float l = hsla.l;
    float a = hsla.a;

    float c = (1.0 - abs(2.0 * l - 1.0)) * s;
    float x = c * (1.0 - abs(fmod(h, 2.0) - 1.0));
    float m = l - c / 2.0;

    float r = 0.0;
    float g = 0.0;
    float b = 0.0;

    if (h >= 0.0 && h < 1.0) {
        r = c;
        g = x;
        b = 0.0;
    } else if (h >= 1.0 && h < 2.0) {
        r = x;
        g = c;
        b = 0.0;
    } else if (h >= 2.0 && h < 3.0) {
        r = 0.0;
        g = c;
        b = x;
    } else if (h >= 3.0 && h < 4.0) {
        r = 0.0;
        g = x;
        b = c;
    } else if (h >= 4.0 && h < 5.0) {
        r = x;
        g = 0.0;
        b = c;
    } else {
        r = c;
        g = 0.0;
        b = x;
    }

    float4 rgba;
    rgba.x = (r + m);
    rgba.y = (g + m);
    rgba.z = (b + m);
    rgba.w = a;
    return rgba;
}

// Converts a sRGB color to the Oklab color space.
// Reference: https://bottosson.github.io/posts/oklab/#converting-from-linear-srgb-to-oklab
float4 srgb_to_oklab(float4 color) {
    // Convert non-linear sRGB to linear sRGB
    color = float4(srgb_to_linear(color.rgb), color.a);

    float l = 0.4122214708 * color.r + 0.5363325363 * color.g + 0.0514459929 * color.b;
    float m = 0.2119034982 * color.r + 0.6806995451 * color.g + 0.1073969566 * color.b;
    float s = 0.0883024619 * color.r + 0.2817188376 * color.g + 0.6299787005 * color.b;

    float l_ = pow(l, 1.0/3.0);
    float m_ = pow(m, 1.0/3.0);
    float s_ = pow(s, 1.0/3.0);

    return float4(
        0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
        color.a
    );
}

// Converts an Oklab color to the sRGB color space.
float4 oklab_to_srgb(float4 color) {
    float l_ = color.r + 0.3963377774 * color.g + 0.2158037573 * color.b;
    float m_ = color.r - 0.1055613458 * color.g - 0.0638541728 * color.b;
    float s_ = color.r - 0.0894841775 * color.g - 1.2914855480 * color.b;

    float l = l_ * l_ * l_;
    float m = m_ * m_ * m_;
    float s = s_ * s_ * s_;

    float3 linear_rgb = float3(
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    );

    // Convert linear sRGB to non-linear sRGB
    return float4(linear_to_srgb(linear_rgb), color.a);
}

// This approximates the error function, needed for the gaussian integral
float2 erf(float2 x) {
    float2 s = sign(x);
    float2 a = abs(x);
    x = 1. + (0.278393 + (0.230389 + 0.078108 * (a * a)) * a) * a;
    x *= x;
    return s - s / (x * x);
}

float blur_along_x(float x, float y, float sigma, float corner, float2 half_size) {
    float delta = min(half_size.y - corner - abs(y), 0.);
    float curved = half_size.x - corner + sqrt(max(0., corner * corner - delta * delta));
    float2 integral = 0.5 + 0.5 * erf((x + float2(-curved, curved)) * (sqrt(0.5) / sigma));
    return integral.y - integral.x;
}

// A standard gaussian function, used for weighting samples
float gaussian(float x, float sigma) {
    return exp(-(x * x) / (2. * sigma * sigma)) / (sqrt(2. * M_PI_F) * sigma);
}

float4 over(float4 below, float4 above) {
    float4 result;
    float alpha = above.a + below.a * (1.0 - above.a);
    result.rgb = (above.rgb * above.a + below.rgb * below.a * (1.0 - above.a)) / alpha;
    result.a = alpha;
    return result;
}

float2 to_tile_position(float2 unit_vertex, AtlasTile tile) {
    float2 atlas_size;
    t_sprite.GetDimensions(atlas_size.x, atlas_size.y);
    return (float2(tile.bounds.origin) + unit_vertex * float2(tile.bounds.size)) / atlas_size;
}

// Selects corner radius based on quadrant.
float pick_corner_radius(float2 center_to_point, Corners corner_radii) {
    if (center_to_point.x < 0.) {
        if (center_to_point.y < 0.) {
            return corner_radii.top_left;
        } else {
            return corner_radii.bottom_left;
        }
    } else {
        if (center_to_point.y < 0.) {
            return corner_radii.top_right;
        } else {
            return corner_radii.bottom_right;
        }
    }
}

float4 to_device_position_transformed(float2 unit_vertex, Bounds bounds,
                                      TransformationMatrix transformation) {
    float2 position = unit_vertex * bounds.size + bounds.origin;
    float2 transformed = mul(position, transformation.rotation_scale) + transformation.translation;
    float2 device_position = transformed / global_viewport_size * float2(2.0, -2.0) + float2(-1.0, 1.0);
    return float4(device_position, 0.0, 1.0);
}

// Implementation of quad signed distance field
float quad_sdf_impl(float2 corner_center_to_point, float corner_radius) {
    if (corner_radius == 0.0) {
        // Fast path for unrounded corners
        return max(corner_center_to_point.x, corner_center_to_point.y);
    } else {
        // Signed distance of the point from a quad that is inset by corner_radius
        // It is negative inside this quad, and positive outside
        float signed_distance_to_inset_quad =
            // 0 inside the inset quad, and positive outside
            length(max(float2(0.0, 0.0), corner_center_to_point)) +
            // 0 outside the inset quad, and negative inside
            min(0.0, max(corner_center_to_point.x, corner_center_to_point.y));

        return signed_distance_to_inset_quad - corner_radius;
    }
}

float quad_sdf(float2 pt, Bounds bounds, Corners corner_radii) {
    float2 half_size = bounds.size / 2.;
    float2 center = bounds.origin + half_size;
    float2 center_to_point = pt - center;
    float corner_radius = pick_corner_radius(center_to_point, corner_radii);
    float2 corner_to_point = abs(center_to_point) - half_size;
    float2 corner_center_to_point = corner_to_point + corner_radius;
    return quad_sdf_impl(corner_center_to_point, corner_radius);
}

GradientColor prepare_gradient_color(uint tag, uint color_space, Hsla solid, LinearColorStop colors[4]) {
    GradientColor output;
    if (tag == 0 || tag == 2 || tag == 3) {
        output.solid = hsla_to_rgba(solid);
    } else if (tag == 1 || tag == 4) {
        // KaminIDE patch: тег 4 — радиальный, цвета готовятся так же
        // (3 занял upstream Checkerboard — у него сплошной цвет).
        output.color0 = hsla_to_rgba(colors[0].color);
        output.color1 = hsla_to_rgba(colors[1].color);

        // Prepare color space in vertex for avoid conversion
        // in fragment shader for performance reasons
        if (color_space == 1) {
            // Oklab
            output.color0 = srgb_to_oklab(output.color0);
            output.color1 = srgb_to_oklab(output.color1);
        }
    }

    return output;
}

/// KaminIDE patch: цвет градиента в точке `t` с учётом промежуточных стопов.
///
/// Два стопа готовит вершинный шейдер (так дешевле), поэтому они приходят
/// готовыми. Промежуточные встречаются заметно реже, и ради них не стоит
/// растить вершинные выходы: нужный отрезок ищется здесь, и переводятся
/// только два его цвета.
/// KaminIDE patch: доля смешения ЦВЕТА при премультиплицированной
/// интерполяции (css-images-3 §3.5.3, css-color-4 §12.3). Смешать
/// `a0·c0` и `a1·c1` и поделить на итоговую прозрачность — то же самое, что
/// взять обычную долю `u·a1 / lerp(a0, a1, u)`. Прозрачность смешивается
/// своей, обычной долей.
float premul_u(float u, float a0, float a1) {
    float a = lerp(a0, a1, u);
    return a > 0.0 ? u * a1 / a : u;
}

float4 gradient_mix(Background background, float t, float4 color0, float4 color1) {
    if (background.stop_count <= 2u) {
        float u = (t - background.colors[0].percentage)
                / max(background.colors[1].percentage - background.colors[0].percentage, 0.0001);
        u = clamp(u, 0.0, 1.0);
        float4 mixed = lerp(color0, color1, premul_u(u, color0.a, color1.a));
        mixed.a = lerp(color0.a, color1.a, u);
        return background.color_space == 1u ? oklab_to_srgb(mixed) : mixed;
    }
    uint last = background.stop_count - 1u;
    uint i = 0u;
    // Отрезок, в который попала точка: стопы упорядочены по доле.
    for (uint k = 0u; k + 1u < background.stop_count; k++) {
        if (t >= background.colors[k].percentage) {
            i = k;
        }
    }
    if (t <= background.colors[0].percentage) {
        i = 0u;
    } else if (t >= background.colors[last].percentage) {
        i = last - 1u;
    }
    float lo = background.colors[i].percentage;
    float hi = background.colors[i + 1u].percentage;
    float u = clamp((t - lo) / max(hi - lo, 0.0001), 0.0, 1.0);
    float4 a = hsla_to_rgba(background.colors[i].color);
    float4 b = hsla_to_rgba(background.colors[i + 1u].color);
    float w = premul_u(u, a.a, b.a);
    float alpha = lerp(a.a, b.a, u);
    if (background.color_space == 1u) {
        a = srgb_to_oklab(a);
        b = srgb_to_oklab(b);
        float4 m = lerp(a, b, w);
        m.a = alpha;
        return oklab_to_srgb(m);
    }
    float4 m = lerp(a, b, w);
    m.a = alpha;
    return m;
}

float2x2 rotate2d(float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return float2x2(c, -s, s, c);
}


// KaminIDE patch: analytic gradients avoid intermediate BGRA tiles.
struct GradientDescriptor {
    float4 geometry;
    float2 css_size;
    uint radial;
    uint repeating;
    uint first;
    uint count;
    uint2 pad;
};
struct GradientStop {
    float4 color;
    float offset;
    uint style;
    uint2 pad;
};
StructuredBuffer<GradientDescriptor> analytic_gradients : register(t5);
StructuredBuffer<GradientStop> analytic_stops : register(t6);

float4 analytic_gradient(uint index, float2 position, Bounds bounds) {
    GradientDescriptor g = analytic_gradients[index];
    // Preserve exact local pixel centers at unit scale, including clipped tiles.
    // Dividing the point before multiplying the size perturbs hard-stop boundaries.
    precise float2 p = position - bounds.origin;
    if (any(g.css_size != bounds.size)) {
        p *= g.css_size / bounds.size;
    }
    precise float t;
    if (g.radial != 0) {
        t = (g.geometry.z <= 0.0 || g.geometry.w <= 0.0)
            ? asfloat(0x7f800000) : length((p - g.geometry.xy) / g.geometry.zw);
    } else {
        precise float2 centered = p - g.css_size * 0.5;
        precise float2 projected = centered * g.geometry.xy;
        t = (projected.x + projected.y) / max(g.geometry.z, 1.192092896e-7) + 0.5;
    }
    GradientStop a = analytic_stops[g.first];
    GradientStop last = analytic_stops[g.first + g.count - 1];
    if (g.repeating != 0) {
        float period = last.offset - a.offset;
        if (period > 0.0) {
            float v = t - a.offset;
            t = a.offset + (v - floor(v / period) * period);
        } else { return floor(saturate(last.color) * 255.0 + 0.5) / 255.0; }
    }
    precise float4 color = last.color;
    if (t <= a.offset) { color = a.color; }
    else {
        [loop] for (uint i = 1; i < g.count; ++i) {
            GradientStop b = analytic_stops[g.first + i];
            if (t >= a.offset && t <= b.offset) {
                precise float k = b.offset > a.offset ? (t - a.offset) / (b.offset - a.offset) : 1.0;
                precise float alpha = a.color.a + (b.color.a - a.color.a) * k;
                precise float kc = alpha > 0.0 ? k * b.color.a / alpha : k;
                color = float4(a.color.rgb + (b.color.rgb - a.color.rgb) * kc, alpha);
                break;
            }
            a = b;
        }
    }
    return floor(saturate(color) * 255.0 + 0.5) / 255.0;
}

float4 gradient_color(Background background,
                      float2 position,
                      Bounds bounds,
                      float4 solid_color, float4 color0, float4 color1) {
    float4 color;

    // KaminIDE patch: tag 5 (analytic) never reaches this function; those quads
    // are drawn by `quad_gradient_fragment`, the only program that references
    // the stop loop and its t5/t6 buffers.
    switch (background.tag) {
        case 0:
            color = solid_color;
            break;
        case 1: {
            // -90 degrees to match the CSS gradient angle.
            float gradient_angle = background.gradient_angle_or_pattern_height;
            float radians = (fmod(gradient_angle, 360.0) - 90.0) * (M_PI_F / 180.0);
            float2 direction = float2(cos(radians), sin(radians));

            // KaminIDE patch: линия градиента по правилам CSS. Прежняя
            // формула ужимала направление по соотношению сторон и на
            // невадратной коробке заваливала угол: у наклонного градиента
            // полосы шли круче браузерных. Длина линии — проекция коробки на
            // направление, доля точки считается от её середины.
            float2 half_size = bounds.size * 0.5;
            float2 center = bounds.origin + half_size;
            float line_length = abs(bounds.size.x * direction.x)
                              + abs(bounds.size.y * direction.y);
            float t = 0.5 + dot(position - center, direction) / max(line_length, 0.0001);

            color = gradient_mix(background, t, color0, color1);
            break;
        }
        // KaminIDE patch: радиальный градиент. Расстояние от центра меряется
        // в долях полуосей эллипса, увеличенных до дальнего угла — это и есть
        // умолчание CSS `radial-gradient(farthest-corner at center)`.
        // Номер 4 = `BackgroundTag::RadialGradient` (3 — upstream Checkerboard).
        case 4: {
            float2 half_size = bounds.size * 0.5;
            float2 center = bounds.origin + half_size;
            // `circle` — один радиус до дальнего угла; `ellipse` — полуоси
            // коробки, растянутые до того же угла.
            float2 radii = background.gradient_angle_or_pattern_height > 0.5
                ? float2(length(half_size), length(half_size))
                : half_size * 1.41421356;
            float2 d = (position - center) / max(radii, float2(0.0001, 0.0001));
            float t = length(d);

            color = gradient_mix(background, t, color0, color1);
            break;
        }
        case 2: {
            float gradient_angle_or_pattern_height = background.gradient_angle_or_pattern_height;
            float pattern_width = (gradient_angle_or_pattern_height / 65535.0f) / 255.0f;
            float pattern_interval = fmod(gradient_angle_or_pattern_height, 65535.0f) / 255.0f;
            float pattern_height = pattern_width + pattern_interval;
            float stripe_angle = M_PI_F / 4.0;
            float pattern_period = pattern_height * sin(stripe_angle);
            float2x2 rotation = rotate2d(stripe_angle);
            float2 relative_position = position - bounds.origin;
            float2 rotated_point = mul(relative_position, rotation);
            float pattern = fmod(rotated_point.x, pattern_period);
            float distance = min(pattern, pattern_period - pattern) - pattern_period * (pattern_width / pattern_height) /  2.0f;
            color = solid_color;
            color.a *= saturate(0.5 - distance);
            break;
        }
        case 3: {
            // checkerboard
            float size = background.gradient_angle_or_pattern_height;
            float2 relative_position = position - bounds.origin;

            float x_index = floor(relative_position.x / size);
            float y_index = floor(relative_position.y / size);
            float should_be_colored = (x_index + y_index) % 2.0;

            color = solid_color;
            color.a *= saturate(should_be_colored);
            break;
        }
    }

    // KaminIDE patch: сглаживание ступенек градиента.
    //
    // Плавный переход между близкими цветами ложится в 8 бит с видимыми
    // полосами: браузер от них уходит упорядоченным подмешиванием шума
    // амплитудой в одну ступень цвета, и градиент выглядит мягким. Без
    // этого наш градиент читался полосатым против того же места в Chrome.
    // Номер 4 — радиальный градиент. Случайный треугольный дизеринг upstream
    // в `case 1` не взят: упорядоченный шум ниже уже сверен с Chrome, а
    // второй слой шума ломал бы точное совпадение RGB.
    if (background.tag == 1 || background.tag == 4) {
        const float bayer[16] = {
             0.0,  8.0,  2.0, 10.0,
            12.0,  4.0, 14.0,  6.0,
             3.0, 11.0,  1.0,  9.0,
            15.0,  7.0, 13.0,  5.0
        };
        // KaminIDE patch: the pattern is anchored at the quad's whole-pixel
        // origin, not the window: the gradient moved by whole pixels (a
        // scroll step drawn as the kept frame moved) keeps its noise, as a
        // tile rastered in content space keeps it in Chromium.
        int2 cell = int2(floor(position - floor(bounds.origin)));
        uint bx = (uint)cell.x & 3u;
        uint by = (uint)cell.y & 3u;
        float noise = (bayer[by * 4u + bx] + 0.5) / 16.0 - 0.5;
        color.rgb += noise / 255.0;
    }

    return color;
}

// Returns the dash velocity of a corner given the dash velocity of the two
// sides, by returning the slower velocity (larger dashes).
//
// Since 0 is used for dash velocity when the border width is 0 (instead of
// +inf), this returns the other dash velocity in that case.
//
// An alternative to this might be to appropriately interpolate the dash
// velocity around the corner, but that seems overcomplicated.
float corner_dash_velocity(float dv1, float dv2) {
    if (dv1 == 0.0) {
        return dv2;
    } else if (dv2 == 0.0) {
        return dv1;
    } else {
        return min(dv1, dv2);
    }
}

// Returns alpha used to render antialiased dashes.
// `t` is within the dash when `fmod(t, period) < length`.
float dash_alpha(
    float t, float period, float length, float dash_velocity,
    float antialias_threshold
) {
    float half_period = period / 2.0;
    float half_length = length / 2.0;
    // Value in [-half_period, half_period]
    // The dash is in [-half_length, half_length]
    float centered = fmod(t + half_period - half_length, period) - half_period;
    // Signed distance for the dash, negative values are inside the dash
    float signed_distance = abs(centered) - half_length;
    // Antialiased alpha based on the signed distance
    return saturate(antialias_threshold - signed_distance / dash_velocity);
}

// This approximates distance to the nearest point to a quarter ellipse in a way
// that is sufficient for anti-aliasing when the ellipse is not very eccentric.
// The components of `point` are expected to be positive.
//
// Negative on the outside and positive on the inside.
float quarter_ellipse_sdf(float2 pt, float2 radii) {
    // Scale the space to treat the ellipse like a unit circle
    float2 circle_vec = pt / radii;
    float unit_circle_sdf = length(circle_vec) - 1.0;
    // Approximate up-scaling of the length by using the average of the radii.
    //
    // TODO: A better solution would be to use the gradient of the implicit
    // function for an ellipse to approximate a scaling factor.
    return unit_circle_sdf * (radii.x + radii.y) * -0.5;
}

/*
**
**              Quads
**
*/

// KaminIDE patch: the rounded clip of the `overflow` boxes a primitive lies in,
// in device pixels (`CornerClip` in scene/corner_clip.rs, same field order);
// an empty rectangle clips nothing. Radii: top left, top right, bottom right,
// bottom left. A primitive names it by its node's id in the thread's curve
// table (`CurveId`, 0: none), which the renderer uploads once per version
// (`gpui::with_corner_clips`), as a clip node is shared, not copied per draw.
struct CornerClip {
    Bounds bounds;
    float4 radii_x;
    float4 radii_y;
};

StructuredBuffer<CornerClip> corner_clips: register(t8);

// KaminIDE patch: vertical corner radii (`CornerEllipse` in scene.rs).
struct CornerEllipse {
    float4 radii_y;
    uint on;
    uint style;
    uint sides;
    uint pad;
    Hsla side_colors[4];
};

struct Quad {
    uint order;
    uint border_style;
    Bounds bounds;
    Bounds content_mask;
    Background background;
    Hsla border_color;
    Corners corner_radii;
    Edges border_widths;
    CornerEllipse ellipse;
    uint corner_clip;
    // KaminIDE patch: преобразование квада. Поле обязано идти последним и
    // совпадать с `Quad` в scene.rs — раскладка структуры не проверяется
    // сборкой, расхождение видно только мусором на экране.
    TransformationMatrix transformation;
};

struct QuadVertexOutput {
    nointerpolation uint quad_id: TEXCOORD0;
    float4 position: SV_Position;
    nointerpolation float4 border_color: COLOR0;
    nointerpolation float4 background_solid: COLOR1;
    nointerpolation float4 background_color0: COLOR2;
    nointerpolation float4 background_color1: COLOR3;
    float4 clip_distance: SV_ClipDistance;
};

struct QuadFragmentInput {
    nointerpolation uint quad_id: TEXCOORD0;
    float4 position: SV_Position;
    nointerpolation float4 border_color: COLOR0;
    nointerpolation float4 background_solid: COLOR1;
    nointerpolation float4 background_color0: COLOR2;
    nointerpolation float4 background_color1: COLOR3;
};

StructuredBuffer<Quad> quads: register(t1);

QuadVertexOutput quad_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint quad_id = batch_start_index + instance_id;
    Quad quad = quads[quad_id];
    // KaminIDE patch: вершина проходит через матрицу — так же, как у спрайтов.
    float4 device_position =
        to_device_position_transformed(unit_vertex, quad.bounds, quad.transformation);

    GradientColor gradient = prepare_gradient_color(
        quad.background.tag,
        quad.background.color_space,
        quad.background.solid,
        quad.background.colors
    );
    float4 clip_distance = distance_from_clip_rect_transformed(
        unit_vertex, quad.bounds, quad.content_mask, quad.transformation);
    float4 border_color = hsla_to_rgba(quad.border_color);

    QuadVertexOutput output;
    output.position = device_position;
    output.border_color = border_color;
    output.quad_id = quad_id;
    output.background_solid = gradient.solid;
    output.background_color0 = gradient.color0;
    output.background_color1 = gradient.color1;
    output.clip_distance = clip_distance;
    return output;
}

// KaminIDE patch: обратное преобразование точки в систему координат квада.
//
// Форма квада (скругления, рамки, градиент) считается по его собственным
// границам. Пока матрица единичная, точка экрана и точка квада совпадают; с
// поворотом — нет, и без обратного хода скругления «съезжали» бы с фигуры.
// KaminIDE patch: the bilinear texel of a sprite at `local_position` (its own
// coordinates), read in its tile's texel coordinates, never in normalized
// atlas UVs. The sampler resolves an atlas coordinate with a fixed sub-texel
// precision, so the same pixel of a sprite got other filter weights wherever
// the atlas put the tile (a frame after an edit, whose tiles sit elsewhere,
// differed from a fresh one by a code). Texels are fetched by integer address
// inside the tile, clamped to its edge (clamp-to-edge of the sprite, no
// neighbour of the shared atlas), and the weights come from the tile-local
// position alone.
float4 tile_texel(float2 local_position, Bounds bounds, AtlasTile tile) {
    int2 tile_origin = int2(tile.bounds.origin);
    int2 tile_last = int2(tile.bounds.size) - 1;
    float2 source_position = (local_position - bounds.origin) / bounds.size * float2(tile.bounds.size);
    float2 p = source_position - 0.5;
    float2 base = floor(p);
    float2 f = p - base;
    int2 t0 = clamp(int2(base), int2(0, 0), tile_last);
    float4 sample = t_sprite.Load(int3(tile_origin + t0, 0));
    // A pixel centre on a texel centre (a sprite drawn 1:1 on the device
    // grid, the common case) has zero weights: the one texel is the bilinear
    // result exactly, so only other pixels read four.
    if (any(f != 0.0)) {
        int2 t1 = clamp(int2(base) + 1, int2(0, 0), tile_last);
        float4 c10 = t_sprite.Load(int3(tile_origin + int2(t1.x, t0.y), 0));
        float4 c01 = t_sprite.Load(int3(tile_origin + int2(t0.x, t1.y), 0));
        float4 c11 = t_sprite.Load(int3(tile_origin + int2(t1.x, t1.y), 0));
        sample = lerp(lerp(sample, c10, f.x), lerp(c01, c11, f.x), f.y);
    }
    return sample;
}

// KaminIDE patch: a texel of an enlarged image between its neighbours by a
// cubic B-spline: the slope goes on over a texel, so no texel is seen as a
// square. Four bilinear reads give the sixteen weights (Sigg, Hadwiger,
// "Fast Third-Order Texture Filtering", GPU Gems 2, 20).
float4 smooth_texel(float2 local_position, Bounds bounds, AtlasTile tile) {
    float2 tile_size = float2(tile.bounds.size);
    float2 p = (local_position - bounds.origin) / bounds.size * tile_size - 0.5;
    float2 base = floor(p);
    float2 f = p - base;
    float2 r = 1.0 - f;
    float2 w0 = r * r * r / 6.0;
    float2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
    float2 w3 = f * f * f / 6.0;
    float2 g0 = w0 + w1;
    float2 g1 = 1.0 - g0;
    // Texel centres are at .5; a read stays inside of the tile.
    float2 last = tile_size - 0.5;
    float2 a = clamp(base - 0.5 + w1 / g0, 0.5, last);
    float2 b = clamp(base + 1.5 + w3 / g1, 0.5, last);
    float2 atlas;
    t_sprite.GetDimensions(atlas.x, atlas.y);
    float2 origin = float2(tile.bounds.origin);
    a = (origin + a) / atlas;
    b = (origin + b) / atlas;
    float4 top = g0.x * t_sprite.SampleLevel(s_sprite, float2(a.x, a.y), 0)
        + g1.x * t_sprite.SampleLevel(s_sprite, float2(b.x, a.y), 0);
    float4 bottom = g0.x * t_sprite.SampleLevel(s_sprite, float2(a.x, b.y), 0)
        + g1.x * t_sprite.SampleLevel(s_sprite, float2(b.x, b.y), 0);
    return g0.y * top + g1.y * bottom;
}

// KaminIDE patch: half a level of colour up or down, another at every device
// pixel (interleaved gradient noise, Jimenez 2014): the steps of eight bits
// on a slow slope are not seen.
float level_noise(float2 pixel) {
    return (frac(52.9829189 * frac(dot(floor(pixel), float2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}

float2 untransform(float2 position, TransformationMatrix t) {
    float2x2 m = t.rotation_scale;
    float det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
    if (abs(det) < 1e-6) {
        return position;
    }
    float2 p = position - t.translation;
    float2x2 inv = float2x2(m[1][1], -m[0][1], -m[1][0], m[0][0]) / det;
    return mul(p, inv);
}

// KaminIDE patch: signed distance (negative inside) of a box to the edge of
// the corner `r` (horizontal, vertical radius) nearest to the point, the
// point mirrored into the bottom right quadrant (`corner_to_point` =
// |center_to_point| - half size). In the corner it is the first-order
// distance f/|grad f| of the ellipse's implicit function, the formula of the
// coverage mask these quads replace (`contour_dist` in kamin-html), exact
// for a circle; elsewhere the distance to the nearer straight side.
float ellipse_box_sdf(float2 corner_to_point, float2 r) {
    // `precise`: one rounding per operation in this order on every adapter
    // (no fused multiply-adds), so GPU and WARP reach the same coverage.
    precise float2 v = -corner_to_point;
    if (r.x > 0.0 && r.y > 0.0 && v.x >= 0.0 && v.y >= 0.0 && v.x < r.x && v.y < r.y) {
        precise float2 u = v / r;
        precise float2 e = 1.0 - u;
        precise float dd = sqrt(e.x * e.x + e.y * e.y);
        precise float2 g = e / r;
        precise float grad = sqrt(g.x * g.x + g.y * g.y) / max(dd, 1e-6);
        // Rationalize |e|-1 before dividing by the gradient: subtracting
        // nearly equal square roots magnifies adapter rounding at the edge.
        precise float small = min(u.x, u.y);
        precise float other = 1.0 - max(u.x, u.y);
        precise float numerator = small * (small - 2.0) + other * other;
        precise float norm_minus_one = numerator / (dd + 1.0);
        precise float d = norm_minus_one / max(grad, 1e-6);
        return d;
    }
    return max(corner_to_point.x, corner_to_point.y);
}

// CSS limits sums of adjacent radii, not each radius to half the box.
// A large corner's domain can cross both midlines.
float4 ellipse_corner(float2 p, float2 half_size, float4 rx, float4 ry, out float distance) {
    float2 sign = float2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    uint at = p.y < 0.0 ? (p.x < 0.0 ? 0u : 1u) : (p.x < 0.0 ? 3u : 2u);
    float4 corner = float4(sign, rx[at], ry[at]);
    distance = max(abs(p.x) - half_size.x, abs(p.y) - half_size.y);
    [unroll] for (uint i = 0u; i < 4u; ++i) {
        float2 s = float2(i == 0u || i == 3u ? -1.0 : 1.0, i < 2u ? -1.0 : 1.0);
        precise float2 v = half_size - p * s;
        if (all(v >= 0.0) && v.x < rx[i] && v.y < ry[i]) {
            precise float d = ellipse_box_sdf(p * s - half_size, float2(rx[i], ry[i]));
            // Opposite corner domains may overlap; the shape is inside all
            // their curves as well as the straight sides of the box.
            if (d > distance) {
                distance = d;
                corner = float4(s, rx[i], ry[i]);
            }
        }
    }
    return corner;
}

float ellipse_rect_sdf(float2 p, float2 half_size, float4 rx, float4 ry) {
    precise float distance;
    ellipse_corner(p, half_size, rx, ry, distance);
    return distance;
}

// KaminIDE patch: the antialiased coverage of the rounded clip at a device
// pixel centre, the half-pixel edge every quad has (css-overflow-3
// §corner-clipping; Blink draws an antialiased `ClipRRectOp`, WebRender
// evaluates the rounded rect per pixel). 1 without a clip.
float corner_clip_coverage(uint id, float2 device_position) {
    if (id == 0u) {
        return 1.0;
    }
    CornerClip clip = corner_clips[id];
    if (clip.bounds.size.x <= 0.0 || clip.bounds.size.y <= 0.0) {
        return 1.0;
    }
    float2 half_size = clip.bounds.size * 0.5;
    float2 p = device_position - (clip.bounds.origin + half_size);
    return saturate(0.5 - ellipse_rect_sdf(p, half_size, clip.radii_x, clip.radii_y));
}

// KaminIDE patch: the premultiplied source an elliptical quad hands the
// blender: `colour * alpha` and alpha in 8-bit steps, times the coverage in
// 8-bit steps, the product rounded to a step in integers. Left as a float
// product of steps, its fractions of 1/65025 of a code reach a blend that may
// round a hair apart on two adapters; with steps every sum stays at least
// 1/255 of a code from a tie (255 is odd), so every adapter writes the same
// byte.
float4 blend_source(float4 color, float coverage) {
    uint4 p = uint4(round(saturate(float4(color.rgb * color.a, color.a)) * 255.0));
    uint m = uint(round(saturate(coverage) * 255.0));
    uint4 steps = (p * m + 127u) / 255u;
    return float4(steps) / 255.0;
}

// KaminIDE patch: distance to the edge of the quad's box inset by `inset`
// (left, top, right, bottom), each corner's radii `r` shrunk by the insets of
// its two sides (css-backgrounds-3 §5.4); far outside when nothing is left.
float inset_ellipse_sdf(float2 center_to_point, float2 half_size, float4 inset, float4 rx, float4 ry) {
    precise float2 inner_min = inset.xy - half_size;
    precise float2 inner_max = half_size - inset.zw;
    precise float2 inner_half = (inner_max - inner_min) / 2.;
    if (inner_half.x <= 0.0 || inner_half.y <= 0.0) {
        return 1.0e6;
    }
    precise float2 inner_point = center_to_point - (inner_min + inner_max) / 2.;
    precise float4 inner_rx = max(rx - inset.xzzx, 0.0);
    precise float4 inner_ry = max(ry - inset.yyww, 0.0);
    precise float d = ellipse_rect_sdf(inner_point, inner_half, inner_rx, inner_ry);
    return d;
}

// KaminIDE patch: a quad with quarter-ellipse corners (css-backgrounds-3
// §5.1): `corner_radii` the horizontal radii, `ellipse.radii_y` the vertical
// ones. The border's inner edge is the box inset by the four border widths
// with each corner's radii shrunk by the widths of its two sides (§5.4); a
// solid border lies over the background between the two edges. A double one
// (`ellipse.style` 1, §4.2) is two such rings: the outer line a third of each
// width (rounded, as `apply::double_border` does), the inner line as wide.
float4 quad_fragment_ellipse(Quad quad, float2 local_position, float4 background_color,
                             float4 border_color) {
    precise float2 half_size = quad.bounds.size / 2.;
    precise float2 center_to_point = local_position - quad.bounds.origin - half_size;
    float4 rx = float4(quad.corner_radii.top_left, quad.corner_radii.top_right,
                      quad.corner_radii.bottom_right, quad.corner_radii.bottom_left);
    float4 ry = quad.ellipse.radii_y;
    precise float outer_sdf;
    float4 corner = ellipse_corner(center_to_point, half_size, rx, ry, outer_sdf);
    bool left = corner.x < 0.0;
    bool top = corner.y < 0.0;
    float4 color = background_color;
    float4 edges = float4(quad.border_widths.left, quad.border_widths.top,
                          quad.border_widths.right, quad.border_widths.bottom);
    // The border's share of the pixel's coverage: the coverage between its
    // edges over the box's (Skia draws the ring as the outer shape minus the
    // inner one). Where a side has no width the edges meet, and the
    // antialiased pixel there takes no border colour.
    precise float covered = saturate(0.5 - outer_sdf);
    if (any(edges != 0.0) && covered > 0.0) {
        precise float inner = saturate(0.5 - inset_ellipse_sdf(center_to_point, half_size, edges, rx, ry));
        precise float ring = covered - inner;
        if (quad.ellipse.style == 1u) {
            float4 line_width = round(edges / 3.0);
            precise float outer_line = covered - saturate(0.5 - inset_ellipse_sdf(center_to_point, half_size, line_width, rx, ry));
            precise float inner_line = saturate(0.5 - inset_ellipse_sdf(center_to_point, half_size, edges - line_width, rx, ry)) - inner;
            ring = max(outer_line, 0.0) + max(inner_line, 0.0);
        }
        if (quad.ellipse.sides != 0u) {
            // The quadrant's horizontal and vertical sides meet on the line
            // from the box's corner to the inner edge's corner (Blink
            // `BoxBorderPainter` clips each side to that miter): the signed
            // distance to it weighs the two colours.
            precise float2 from_edge = half_size - center_to_point * corner.xy;
            // `precise` throughout (the colour conversion included): one
            // rounding per operation, so GPU and WARP pick the same bytes.
            float2 width = float2(left ? edges.x : edges.z, top ? edges.y : edges.w);
            precise float miter = (from_edge.x * width.y - from_edge.y * width.x) / max(sqrt(width.x * width.x + width.y * width.y), 1e-6);
            precise float4 horizontal = hsla_to_rgba(quad.ellipse.side_colors[top ? 0 : 2]);
            precise float4 vertical = hsla_to_rgba(quad.ellipse.side_colors[left ? 3 : 1]);
            precise float4 mixed = lerp(vertical, horizontal, saturate(0.5 + miter));
            border_color = mixed;
        }
        precise float4 blended_border = over(background_color, border_color);
        precise float4 ringed = lerp(background_color, blended_border, saturate(ring / covered));
        color = ringed;
    }
    // Premultiplied output, drawn with the premultiplied blender
    // (`draw_quads`): the values the masked group it replaces hands the
    // blender. Its buffer stores `colour * alpha` and alpha in 8-bit steps,
    // its mask the coverage in 8-bit steps, and its composite multiplies the
    // two (`group_source_with`), its product rounded to a step.
    return blend_source(color, covered);
}
float4 quad_fragment_impl(Quad quad, float2 local_position, float4 background_color,
                          float4 input_border_color) {
    if (quad.ellipse.on != 0) {
        return quad_fragment_ellipse(quad, local_position, background_color, input_border_color);
    }

    bool unrounded = quad.corner_radii.top_left == 0.0 &&
        quad.corner_radii.top_right == 0.0 &&
        quad.corner_radii.bottom_left == 0.0 &&
        quad.corner_radii.bottom_right == 0.0;

    // Fast path when the quad is not rounded and doesn't have any border
    if (quad.border_widths.top == 0.0 &&
        quad.border_widths.left == 0.0 &&
        quad.border_widths.right == 0.0 &&
        quad.border_widths.bottom == 0.0 &&
        unrounded) {
        return background_color;
    }

    float2 size = quad.bounds.size;
    float2 half_size = size / 2.;
    float2 the_point = local_position - quad.bounds.origin;
    float2 center_to_point = the_point - half_size;

    // Signed distance field threshold for inclusion of pixels. 0.5 is the
    // minimum distance between the center of the pixel and the edge.
    const float antialias_threshold = 0.5;

    // Radius of the nearest corner
    float corner_radius = pick_corner_radius(center_to_point, quad.corner_radii);

    float2 border = float2(
        center_to_point.x < 0.0 ? quad.border_widths.left : quad.border_widths.right,
        center_to_point.y < 0.0 ? quad.border_widths.top : quad.border_widths.bottom
    );

    // 0-width borders are reduced so that `inner_sdf >= antialias_threshold`.
    // The purpose of this is to not draw antialiasing pixels in this case.
    float2 reduced_border = float2(
        border.x == 0.0 ? -antialias_threshold : border.x,
        border.y == 0.0 ? -antialias_threshold : border.y
    );

    // Vector from the corner of the quad bounds to the point, after mirroring
    // the point into the bottom right quadrant. Both components are <= 0.
    float2 corner_to_point = abs(center_to_point) - half_size;

    // Vector from the point to the center of the rounded corner's circle, also
    // mirrored into bottom right quadrant.
    float2 corner_center_to_point = corner_to_point + corner_radius;

    // Whether the nearest point on the border is rounded
    bool is_near_rounded_corner =
        corner_center_to_point.x >= 0.0 &&
        corner_center_to_point.y >= 0.0;

    // Vector from straight border inner corner to point.
    //
    // 0-width borders are turned into width -1 so that inner_sdf is > 1.0 near
    // the border. Without this, antialiasing pixels would be drawn.
    // KaminIDE patch: внутренний прямоугольник рамки строится из ЧЕТЫРЁХ ширин
    // сразу, а не из одной на полукоробку. Прежде ширина выбиралась по знаку
    // `center_to_point`, и сторона обрезалась по средней линии коробки:
    // `border-bottom: 96px` на коробке высотой 96 красил только нижние 48 px.
    // Симметричную рамку формула повторяет бит в бит, а перекрывающие коробку
    // ширины вырождают внутренний прямоугольник — разность даёт сплошную
    // заливку сама, без отдельной ветки.
    float4 reduced_edges = float4(
        quad.border_widths.left == 0.0 ? -antialias_threshold : quad.border_widths.left,
        quad.border_widths.top == 0.0 ? -antialias_threshold : quad.border_widths.top,
        quad.border_widths.right == 0.0 ? -antialias_threshold : quad.border_widths.right,
        quad.border_widths.bottom == 0.0 ? -antialias_threshold : quad.border_widths.bottom
    );
    float2 inner_min = reduced_edges.xy - half_size;
    float2 inner_max = half_size - reduced_edges.zw;
    float2 straight_border_inner_corner_to_point =
        max(inner_min - center_to_point, center_to_point - inner_max);

    // Whether the point is beyond the inner edge of the straight border
    bool is_beyond_inner_straight_border =
        straight_border_inner_corner_to_point.x > 0.0 ||
        straight_border_inner_corner_to_point.y > 0.0;

    // Whether the point is far enough inside the quad, such that the pixels are
    // not affected by the straight border.
    bool is_within_inner_straight_border =
        straight_border_inner_corner_to_point.x < -antialias_threshold &&
        straight_border_inner_corner_to_point.y < -antialias_threshold;

    // Fast path for points that must be part of the background
    if (is_within_inner_straight_border && !is_near_rounded_corner) {
        return background_color;
    }

    // Signed distance of the point to the outside edge of the quad's border
    float outer_sdf = quad_sdf_impl(corner_center_to_point, corner_radius);

    // Approximate signed distance of the point to the inside edge of the quad's
    // border. It is negative outside this edge (within the border), and
    // positive inside.
    //
    // This is not always an accurate signed distance:
    // * The rounded portions with varying border width use an approximation of
    //   nearest-point-on-ellipse.
    // * When it is quickly known to be outside the edge, -1.0 is used.
    float inner_sdf = 0.0;
    if (corner_center_to_point.x <= 0.0 || corner_center_to_point.y <= 0.0) {
        // Fast paths for straight borders
        inner_sdf = -max(straight_border_inner_corner_to_point.x,
                        straight_border_inner_corner_to_point.y);
    } else if (is_beyond_inner_straight_border) {
        // Fast path for points that must be outside the inner edge
        inner_sdf = -1.0;
    } else if (reduced_border.x == reduced_border.y) {
        // Fast path for circular inner edge.
        inner_sdf = -(outer_sdf + reduced_border.x);
    } else {
        float2 ellipse_radii = max(float2(0.0, 0.0), float2(corner_radius, corner_radius) - reduced_border);
        inner_sdf = quarter_ellipse_sdf(corner_center_to_point, ellipse_radii);
    }

    // Negative when inside the border
    float border_sdf = max(inner_sdf, outer_sdf);

    float4 color = background_color;
    if (border_sdf < antialias_threshold) {
        float4 border_color = input_border_color;
        // Dashed border logic when border_style == 1
        // KaminIDE patch: 2 — точечная рамка, тот же узор с квадратной ячейкой.
        if (quad.border_style == 1 || quad.border_style == 2) {
            // Position along the perimeter in "dash space", where each dash
            // period has length 1
            float t = 0.0;

            // Total number of dash periods, so that the dash spacing can be
            // adjusted to evenly divide it
            float max_t = 0.0;

            // Border width is proportional to dash size. This is the behavior
            // used by browsers, but also avoids dashes from different segments
            // overlapping when dash size is smaller than the border width.
            //
            // Dash pattern: (2 * border width) dash, (1 * border width) gap
            // KaminIDE patch: у точечной рамки штрих равен зазору — так её и
            // рисует браузер; у штриховой штрих вдвое длиннее.
            const float dash_length_per_width = (quad.border_style == 2) ? 1.0 : 2.0;
            const float dash_gap_per_width = 1.0;
            const float dash_period_per_width = dash_length_per_width + dash_gap_per_width;

            // Since the dash size is determined by border width, the density of
            // dashes varies. Multiplying a pixel distance by this returns a
            // position in dash space - it has units (dash period / pixels). So
            // a dash velocity of (1 / 10) is 1 dash every 10 pixels.
            float dash_velocity = 0.0;

            // Dividing this by the border width gives the dash velocity
            const float dv_numerator = 1.0 / dash_period_per_width;

            if (unrounded) {
                // When corners aren't rounded, the dashes are separately laid
                // out on each straight line, rather than around the whole
                // perimeter. This way each line starts and ends with a dash.
                bool is_horizontal = corner_center_to_point.x < corner_center_to_point.y;
                // Choosing the right border width for dashed borders.
                // TODO: A better solution exists taking a look at the whole file.
                // this does not fix single dashed borders at the corners
                float2 dashed_border = float2(
                    max(quad.border_widths.bottom, quad.border_widths.top),
                    max(quad.border_widths.right, quad.border_widths.left)
                );
                float border_width = is_horizontal ? dashed_border.x : dashed_border.y;
                dash_velocity = dv_numerator / border_width;
                t = is_horizontal ? the_point.x : the_point.y;
                t *= dash_velocity;
                max_t = is_horizontal ? size.x : size.y;
                max_t *= dash_velocity;
            } else {
                // When corners are rounded, the dashes are laid out clockwise
                // around the whole perimeter.

                float r_tr = quad.corner_radii.top_right;
                float r_br = quad.corner_radii.bottom_right;
                float r_bl = quad.corner_radii.bottom_left;
                float r_tl = quad.corner_radii.top_left;

                float w_t = quad.border_widths.top;
                float w_r = quad.border_widths.right;
                float w_b = quad.border_widths.bottom;
                float w_l = quad.border_widths.left;

                // Straight side dash velocities
                float dv_t = w_t <= 0.0 ? 0.0 : dv_numerator / w_t;
                float dv_r = w_r <= 0.0 ? 0.0 : dv_numerator / w_r;
                float dv_b = w_b <= 0.0 ? 0.0 : dv_numerator / w_b;
                float dv_l = w_l <= 0.0 ? 0.0 : dv_numerator / w_l;

                // Straight side lengths in dash space
                float s_t = (size.x - r_tl - r_tr) * dv_t;
                float s_r = (size.y - r_tr - r_br) * dv_r;
                float s_b = (size.x - r_br - r_bl) * dv_b;
                float s_l = (size.y - r_bl - r_tl) * dv_l;

                float corner_dash_velocity_tr = corner_dash_velocity(dv_t, dv_r);
                float corner_dash_velocity_br = corner_dash_velocity(dv_b, dv_r);
                float corner_dash_velocity_bl = corner_dash_velocity(dv_b, dv_l);
                float corner_dash_velocity_tl = corner_dash_velocity(dv_t, dv_l);

                // Corner lengths in dash space
                float c_tr = r_tr * (M_PI_F / 2.0) * corner_dash_velocity_tr;
                float c_br = r_br * (M_PI_F / 2.0) * corner_dash_velocity_br;
                float c_bl = r_bl * (M_PI_F / 2.0) * corner_dash_velocity_bl;
                float c_tl = r_tl * (M_PI_F / 2.0) * corner_dash_velocity_tl;

                // Cumulative dash space upto each segment
                float upto_tr = s_t;
                float upto_r = upto_tr + c_tr;
                float upto_br = upto_r + s_r;
                float upto_b = upto_br + c_br;
                float upto_bl = upto_b + s_b;
                float upto_l = upto_bl + c_bl;
                float upto_tl = upto_l + s_l;
                max_t = upto_tl + c_tl;

                if (is_near_rounded_corner) {
                    float radians = atan2(corner_center_to_point.y, corner_center_to_point.x);
                    float corner_t = radians * corner_radius;

                    if (center_to_point.x >= 0.0) {
                        if (center_to_point.y < 0.0) {
                            dash_velocity = corner_dash_velocity_tr;
                            // Subtracted because radians is pi/2 to 0 when
                            // going clockwise around the top right corner,
                            // since the y axis has been flipped
                            t = upto_r - corner_t * dash_velocity;
                        } else {
                            dash_velocity = corner_dash_velocity_br;
                            // Added because radians is 0 to pi/2 when going
                            // clockwise around the bottom-right corner
                            t = upto_br + corner_t * dash_velocity;
                        }
                    } else {
                        if (center_to_point.y >= 0.0) {
                            dash_velocity = corner_dash_velocity_bl;
                            // Subtracted because radians is pi/1 to 0 when
                            // going clockwise around the bottom-left corner,
                            // since the x axis has been flipped
                            t = upto_l - corner_t * dash_velocity;
                        } else {
                            dash_velocity = corner_dash_velocity_tl;
                            // Added because radians is 0 to pi/2 when going
                            // clockwise around the top-left corner, since both
                            // axis were flipped
                            t = upto_tl + corner_t * dash_velocity;
                        }
                    }
                } else {
                    // Straight borders
                    bool is_horizontal = corner_center_to_point.x < corner_center_to_point.y;
                    if (is_horizontal) {
                        if (center_to_point.y < 0.0) {
                            dash_velocity = dv_t;
                            t = (the_point.x - r_tl) * dash_velocity;
                        } else {
                            dash_velocity = dv_b;
                            t = upto_bl - (the_point.x - r_bl) * dash_velocity;
                        }
                    } else {
                        if (center_to_point.x < 0.0) {
                            dash_velocity = dv_l;
                            t = upto_tl - (the_point.y - r_tl) * dash_velocity;
                        } else {
                            dash_velocity = dv_r;
                            t = upto_r + (the_point.y - r_tr) * dash_velocity;
                        }
                    }
                }
            }
            float dash_length = dash_length_per_width / dash_period_per_width;
            float desired_dash_gap = dash_gap_per_width / dash_period_per_width;

            // Straight borders should start and end with a dash, so max_t is
            // reduced to cause this.
            max_t -= unrounded ? dash_length : 0.0;
            if (max_t >= 1.0) {
                // Adjust dash gap to evenly divide max_t
                float dash_count = floor(max_t);
                float dash_period = max_t / dash_count;
                border_color.a *= dash_alpha(t, dash_period, dash_length, dash_velocity, antialias_threshold);
            } else if (unrounded) {
                // When there isn't enough space for the full gap between the
                // two start / end dashes of a straight border, reduce gap to
                // make them fit.
                float dash_gap = max_t - dash_length;
                if (dash_gap > 0.0) {
                    float dash_period = dash_length + dash_gap;
                    border_color.a *= dash_alpha(t, dash_period, dash_length, dash_velocity, antialias_threshold);
                }
            }
        }

        // Blend the border on top of the background and then linearly interpolate
        // between the two as we slide inside the background.
        float4 blended_border = over(background_color, border_color);
        color = lerp(background_color, blended_border,
                    saturate(antialias_threshold - inner_sdf));
    }

    return color * float4(1.0, 1.0, 1.0, saturate(antialias_threshold - outer_sdf));
}

/*
**
**              Shadows
**
*/

struct Shadow {
    uint order;
    float blur_radius;
    Bounds bounds;
    Corners corner_radii;
    Bounds content_mask;
    Hsla color;
    // KaminIDE patch: прежние наши `inset` + `box_bounds` слиты в поля
    // upstream; раскладка обязана совпадать с `struct Shadow` в scene.rs.
    Bounds element_bounds;
    Corners element_corner_radii;
    uint inset;
    uint pad; // align to 8 bytes
    uint corner_clip;
};

struct ShadowVertexOutput {
    nointerpolation uint shadow_id: TEXCOORD0;
    float4 position: SV_Position;
    nointerpolation float4 color: COLOR;
    float4 clip_distance: SV_ClipDistance;
};

struct ShadowFragmentInput {
  nointerpolation uint shadow_id: TEXCOORD0;
  float4 position: SV_Position;
  nointerpolation float4 color: COLOR;
};

StructuredBuffer<Shadow> shadows: register(t1);

ShadowVertexOutput shadow_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint shadow_id = batch_start_index + instance_id;
    Shadow shadow = shadows[shadow_id];

    Bounds bounds;
    if (shadow.inset != 0u) {
        bounds = shadow.element_bounds;
    } else {
        // Leave room for the gaussian tail outside the shadow rect.
        float margin = 3.0 * shadow.blur_radius;
        bounds = shadow.bounds;
        bounds.origin -= margin;
        bounds.size += 2.0 * margin;
    }

    float4 device_position = to_device_position(unit_vertex, bounds);
    float4 clip_distance = distance_from_clip_rect(unit_vertex, bounds, shadow.content_mask);
    float4 color = hsla_to_rgba(shadow.color);

    ShadowVertexOutput output;
    output.position = device_position;
    output.color = color;
    output.shadow_id = shadow_id;
    output.clip_distance = clip_distance;

    return output;
}

float4 shadow_fragment(ShadowFragmentInput input): SV_TARGET {
    input.position.xy += global_origin;
    Shadow shadow = shadows[input.shadow_id];

    float2 half_size = shadow.bounds.size / 2.;
    float2 center = shadow.bounds.origin + half_size;
    float2 point0 = input.position.xy - center;
    float corner_radius = pick_corner_radius(point0, shadow.corner_radii);

    float alpha;
    if (shadow.blur_radius == 0.) {
        float distance = quad_sdf(input.position.xy, shadow.bounds, shadow.corner_radii);
        alpha = saturate(0.5 - distance);
    } else {
        // The signal is only non-zero in a limited range, so don't waste samples
        float low = point0.y - half_size.y;
        float high = point0.y + half_size.y;
        float start = clamp(-3. * shadow.blur_radius, low, high);
        float end = clamp(3. * shadow.blur_radius, low, high);

        // Accumulate samples (we can get away with surprisingly few samples)
        float step = (end - start) / 4.;
        float y = start + step * 0.5;
        alpha = 0.;
        for (int i = 0; i < 4; i++) {
            alpha += blur_along_x(point0.x, point0.y - y, shadow.blur_radius,
                                corner_radius, half_size) *
                    gaussian(y, shadow.blur_radius) * step;
            y += step;
        }
    }

    if (shadow.inset != 0u) {
        // The inset shadow is the complement of the (blurred) hole rect, clipped to the element.
        // `saturate(0.5 - d)` gives a 1-pixel antialiased edge: d <= -0.5 -> 1, d >= 0.5 -> 0.
        alpha = 1.0 - alpha;
        float element_distance = quad_sdf(input.position.xy, shadow.element_bounds,
                                          shadow.element_corner_radii);
        alpha *= saturate(0.5 - element_distance);
    }

    // KaminIDE patch: наружная тень вырезается коробкой самого элемента
    // (css-backgrounds-3 §box-shadow: «the shadow is not painted inside the
    // border box»; Blink `BoxPainterBase::PaintNormalBoxShadow` →
    // `ClipToBorderEdge`). Сквозь прозрачный фон тень больше не видна
    // сплошным пятном; край — тот же полупиксельный переход, что у квада.
    // Внутреннюю тень (прежний наш `inset`-путь) теперь считает upstream
    // выше: дополнение «дыры», обрезанное коробкой элемента.
    if (shadow.inset == 0u) {
        float own = quad_sdf(input.position.xy, shadow.element_bounds,
                             shadow.element_corner_radii);
        alpha *= saturate(own + 0.5);
    }
    alpha *= corner_clip_coverage(shadow.corner_clip, input.position.xy);
    return input.color * float4(1., 1., 1., alpha);
}

/*
**
**              Path Rasterization
**
*/

struct PathRasterizationSprite {
    float2 xy_position;
    float2 st_position;
    Background color;
    Bounds bounds;
    Bounds color_bounds;
    TransformationMatrix color_transform;
    uint corner_clip;
};

StructuredBuffer<PathRasterizationSprite> path_rasterization_sprites: register(t1);

struct PathVertexOutput {
    float4 position: SV_Position;
    float2 st_position: TEXCOORD0;
    nointerpolation uint vertex_id: TEXCOORD1;
    float4 clip_distance: SV_ClipDistance;
};

struct PathFragmentInput {
    float4 position: SV_Position;
    float2 st_position: TEXCOORD0;
    nointerpolation uint vertex_id: TEXCOORD1;
};

PathVertexOutput path_rasterization_vertex(uint vertex_id: SV_VertexID) {
    PathRasterizationSprite sprite = path_rasterization_sprites[vertex_id];

    PathVertexOutput output;
    output.position = to_device_position_impl(sprite.xy_position);
    output.st_position = sprite.st_position;
    output.vertex_id = vertex_id;
    output.clip_distance = distance_from_clip_rect_impl(sprite.xy_position, sprite.bounds);

    return output;
}

float4 path_rasterization_fragment(PathFragmentInput input): SV_Target {
    float2 dx = ddx(input.st_position);
    float2 dy = ddy(input.st_position);
    PathRasterizationSprite sprite = path_rasterization_sprites[input.vertex_id];

    Background background = sprite.color;
    Bounds bounds = sprite.color_bounds;

    float alpha;
    if (length(float2(dx.x, dy.x))) {
        alpha = 1.0;
    } else {
        float2 gradient = 2.0 * input.st_position.xx * float2(dx.x, dy.x) - float2(dx.y, dy.y);
        float f = input.st_position.x * input.st_position.x - input.st_position.y;
        float distance = f / length(gradient);
        alpha = saturate(0.5 - distance);
    }
    alpha *= corner_clip_coverage(sprite.corner_clip, input.position.xy);

    GradientColor gradient = prepare_gradient_color(
        background.tag, background.color_space, background.solid, background.colors);

    float2 color_position = mul(input.position.xy, sprite.color_transform.rotation_scale)
        + sprite.color_transform.translation;
    float4 color = gradient_color(background, color_position, bounds,
        gradient.solid, gradient.color0, gradient.color1);
    return float4(color.rgb * color.a * alpha, alpha * color.a);
}

/*
**
**              Path Sprites
**
*/

struct PathSprite {
    Bounds bounds;
};

struct PathSpriteVertexOutput {
    float4 position: SV_Position;
};

StructuredBuffer<PathSprite> path_sprites: register(t1);
// KaminIDE patch: the batch's 4x multisampled paths, read sample by sample
// (`path_pass.rs`); no resolved copy of the intermediate exists.
Texture2DMS<float4, 4> t_path_samples: register(t7);

PathSpriteVertexOutput path_sprite_vertex(uint vertex_id: SV_VertexID, uint sprite_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    PathSprite sprite = path_sprites[sprite_id];

    // Don't apply content mask because it was already accounted for when rasterizing the path
    PathSpriteVertexOutput output;
    output.position = to_device_position(unit_vertex, sprite.bounds);
    return output;
}

// KaminIDE patch: the resolve of the pixel's samples, in integers: each
// 8-bit sample once, their sum rounded half up. The same bytes on every
// adapter and in every frame, whatever part of the intermediate a batch used.
float4 path_sprite_fragment(PathSpriteVertexOutput input): SV_Target {
    int2 texel = int2(input.position.xy);
    uint4 sum = uint4(0, 0, 0, 0);
    [unroll] for (int i = 0; i < 4; i++) {
        sum += uint4(round(t_path_samples.Load(texel, i) * 255.0));
    }
    return float4((sum + 2u) / 4u) / 255.0;
}

/*
**
**              Underlines
**
*/

struct Underline {
    uint order;
    uint pad;
    Bounds bounds;
    Bounds content_mask;
    Hsla color;
    float thickness;
    uint wavy;
    uint corner_clip;
};

struct UnderlineVertexOutput {
  nointerpolation uint underline_id: TEXCOORD0;
  float4 position: SV_Position;
  nointerpolation float4 color: COLOR;
  float4 clip_distance: SV_ClipDistance;
};

struct UnderlineFragmentInput {
  nointerpolation uint underline_id: TEXCOORD0;
  float4 position: SV_Position;
  nointerpolation float4 color: COLOR;
};

StructuredBuffer<Underline> underlines: register(t1);

UnderlineVertexOutput underline_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint underline_id = batch_start_index + instance_id;
    Underline underline = underlines[underline_id];
    float4 device_position = to_device_position(unit_vertex, underline.bounds);
    float4 clip_distance = distance_from_clip_rect(unit_vertex, underline.bounds,
                                                    underline.content_mask);
    float4 color = hsla_to_rgba(underline.color);

    UnderlineVertexOutput output;
    output.position = device_position;
    output.color = color;
    output.underline_id = underline_id;
    output.clip_distance = clip_distance;
    return output;
}

float4 underline_fragment(UnderlineFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    const float WAVE_FREQUENCY = 2.0;
    const float WAVE_HEIGHT_RATIO = 0.8;

    Underline underline = underlines[input.underline_id];
    float clip = corner_clip_coverage(underline.corner_clip, input.position.xy);
    if (underline.wavy) {
        float half_thickness = underline.thickness * 0.5;
        float2 origin = underline.bounds.origin;

        float2 local = input.position.xy - origin;
        float2 extent = underline.bounds.size;
        uint turn = underline.pad & 3u;
        if (turn == 1u) { local = float2(local.y, extent.x - local.x); }
        if (turn == 2u) { local = extent - local; }
        if (turn == 3u) { local = float2(extent.y - local.y, local.x); }
        float height = (turn & 1u) ? extent.x : extent.y;
        float2 st = (local / height) - float2(0., 0.5);
        float frequency = (M_PI_F * WAVE_FREQUENCY * underline.thickness) / height;
        float amplitude = (underline.thickness * WAVE_HEIGHT_RATIO) / height;

        float sine = sin(st.x * frequency) * amplitude;
        float dSine = cos(st.x * frequency) * amplitude * frequency;
        float distance = (st.y - sine) / sqrt(1. + dSine * dSine);
        float distance_in_pixels = distance * height;
        float distance_from_top_border = distance_in_pixels - half_thickness;
        float distance_from_bottom_border = distance_in_pixels + half_thickness;
        float alpha = saturate(
            0.5 - max(-distance_from_bottom_border, distance_from_top_border));
        return input.color * float4(1., 1., 1., alpha * clip);
    } else {
        return input.color * float4(1., 1., 1., clip);
    }
}

/*
**
**              Monochrome sprites
**
*/

struct MonochromeSprite {
    uint order;
    uint pad;
    Bounds bounds;
    Bounds content_mask;
    Hsla color;
    AtlasTile tile;
    uint corner_clip;
    TransformationMatrix transformation;
};

struct MonochromeSpriteVertexOutput {
    nointerpolation uint sprite_id: TEXCOORD0;
    float4 position: SV_Position;
    nointerpolation float4 color: COLOR;
    float4 clip_distance: SV_ClipDistance;
};

struct MonochromeSpriteFragmentInput {
    nointerpolation uint sprite_id: TEXCOORD0;
    float4 position: SV_Position;
    nointerpolation float4 color: COLOR;
    float4 clip_distance: SV_ClipDistance;
};

StructuredBuffer<MonochromeSprite> mono_sprites: register(t1);

MonochromeSpriteVertexOutput monochrome_sprite_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint sprite_id = batch_start_index + instance_id;
    MonochromeSprite sprite = mono_sprites[sprite_id];
    float4 device_position =
        to_device_position_transformed(unit_vertex, sprite.bounds, sprite.transformation);
    float4 clip_distance = distance_from_clip_rect_transformed(unit_vertex, sprite.bounds, sprite.content_mask, sprite.transformation);
    float4 color = hsla_to_rgba(sprite.color);

    MonochromeSpriteVertexOutput output;
    output.sprite_id = sprite_id;
    output.position = device_position;
    output.color = color;
    output.clip_distance = clip_distance;
    return output;
}

// KaminIDE patch: a glyph is read in its tile's own texels (`tile_texel`),
// as an image is: normalized atlas coordinates gave a glyph other filter
// weights wherever the atlas put its tile, so the same glyph in two tiles
// (a fresh document's font instance, a replayed frame) differed by a code.
float4 sprite_texel(MonochromeSpriteFragmentInput input) {
    MonochromeSprite sprite = mono_sprites[input.sprite_id];
    float2 local_position = untransform(input.position.xy, sprite.transformation);
    return tile_texel(local_position, sprite.bounds, sprite.tile);
}

float4 monochrome_sprite_fragment(MonochromeSpriteFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    float sample = sprite_texel(input).r;
    float alpha_corrected = apply_contrast_and_gamma_correction(sample, input.color.rgb, grayscale_enhanced_contrast, gamma_ratios);
    float clip = corner_clip_coverage(mono_sprites[input.sprite_id].corner_clip, input.position.xy);
    return float4(input.color.rgb, input.color.a * alpha_corrected * clip);
}

MonochromeSpriteVertexOutput subpixel_sprite_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    return monochrome_sprite_vertex(vertex_id, instance_id);
}

SubpixelSpriteFragmentOutput subpixel_sprite_fragment(MonochromeSpriteFragmentInput input) {
    input.position.xy += global_origin;
    float3 sample = sprite_texel(input).rgb;
    if (is_bgr) {
        sample = sample.bgr;
    }
    float3 alpha_corrected = apply_contrast_and_gamma_correction3(sample, input.color.rgb, subpixel_enhanced_contrast, gamma_ratios);

    SubpixelSpriteFragmentOutput output;
    output.foreground = float4(input.color.rgb, 1.0f);
    float clip = corner_clip_coverage(mono_sprites[input.sprite_id].corner_clip, input.position.xy);
    output.alpha = float4(input.color.a * alpha_corrected * clip, 1.0f);
    return output;
}

/*
**
**              Polychrome sprites
**
*/

struct PolychromeSprite {
    uint order;
    uint pad;
    uint grayscale;
    float opacity;
    Bounds bounds;
    Bounds content_mask;
    Corners corner_radii;
    AtlasTile tile;
    // KaminIDE patch: cell size of a repeated image (`PolychromeSprite::pattern`); zero: none.
    float2 pattern;
    // KaminIDE patch: the colour the image is mixed with (`PolychromeSprite::wash`).
    float4 wash;
    uint corner_clip;
    // KaminIDE patch: см. `Quad::transformation`.
    TransformationMatrix transformation;
};

struct PolychromeSpriteVertexOutput {
    nointerpolation uint sprite_id: TEXCOORD0;
    float4 position: SV_Position;
    float2 tile_position: POSITION;
    float4 clip_distance: SV_ClipDistance;
};

struct PolychromeSpriteFragmentInput {
    nointerpolation uint sprite_id: TEXCOORD0;
    float4 position: SV_Position;
    float2 tile_position: POSITION;
};

StructuredBuffer<PolychromeSprite> poly_sprites: register(t1);

PolychromeSpriteVertexOutput polychrome_sprite_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint sprite_id = batch_start_index + instance_id;
    PolychromeSprite sprite = poly_sprites[sprite_id];
    // KaminIDE patch: картинка внутри преобразованного элемента поворачивается
    // вместе с ним.
    float4 device_position =
        to_device_position_transformed(unit_vertex, sprite.bounds, sprite.transformation);
    float4 clip_distance = distance_from_clip_rect_transformed(
        unit_vertex, sprite.bounds, sprite.content_mask, sprite.transformation);
    float2 tile_position = to_tile_position(unit_vertex, sprite.tile);

    PolychromeSpriteVertexOutput output;
    output.position = device_position;
    output.tile_position = tile_position;
    output.sprite_id = sprite_id;
    output.clip_distance = clip_distance;
    return output;
}

float4 polychrome_sprite_fragment(PolychromeSpriteFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    PolychromeSprite sprite = poly_sprites[input.sprite_id];
    // KaminIDE patch: координаты самого спрайта.
    float2 local_position = untransform(input.position.xy, sprite.transformation);
    // KaminIDE patch: a repeated image reads the cell under the pixel as the
    // cell's own sprite would (`PolychromeSprite::pattern`). Cells are whole
    // device pixels laid from the sprite's origin, so their edges are exact.
    Bounds cell = sprite.bounds;
    if (sprite.pattern.x > 0.0 && sprite.pattern.y > 0.0) {
        float2 k = clamp(
            floor((local_position - sprite.bounds.origin) / sprite.pattern),
            float2(0.0, 0.0),
            max(round(sprite.bounds.size / sprite.pattern) - 1.0, float2(0.0, 0.0)));
        cell.origin = sprite.bounds.origin + k * sprite.pattern;
        cell.size = sprite.pattern;
    }
    // KaminIDE patch: the image is read in its tile's own texels (`tile_texel`).
    float4 sample;
    if ((sprite.pad & 1u) != 0u) {
        int2 tile_last = int2(sprite.tile.bounds.size) - 1;
        float2 source_position = (local_position - cell.origin)
            / cell.size * float2(sprite.tile.bounds.size);
        int2 source_texel = clamp(int2(floor(source_position)), int2(0, 0), tile_last);
        sample = t_sprite.Load(int3(int2(sprite.tile.bounds.origin) + source_texel, 0));
    } else if ((sprite.pad & 2u) != 0u) {
        sample = smooth_texel(local_position, cell, sprite.tile);
    } else {
        sample = tile_texel(local_position, cell, sprite.tile);
    }
    if ((sprite.pad & 2u) != 0u) {
        sample.rgb = lerp(sample.rgb, sprite.wash.rgb, sprite.wash.a) + level_noise(input.position.xy);
    }
    float distance = quad_sdf(local_position, sprite.bounds, sprite.corner_radii);

    float4 color = sample;
    // The blend multiplies by alpha: a texture that has it done already (a
    // page of Chromium) would get dark edges around its letters.
    if ((sprite.pad & 4u) != 0u && color.a < 1.0) {
        color.rgb /= max(color.a, 1.0 / 255.0);
    }
    if (sprite.grayscale != 0u) {
        float3 grayscale = dot(color.rgb, GRAYSCALE_FACTORS);
        color = float4(grayscale, sample.a);
    }
    color.a *= sprite.opacity * saturate(0.5 - distance)
        * corner_clip_coverage(sprite.corner_clip, input.position.xy);
    return color;
}

// KaminIDE patch: an opaque page whose ground is seen through (`SPRITE_KEYED`).
//
// Chromium colours the edges of its letters only on a ground it knows, so the
// page is drawn on one flat colour, the key (`ground_of`), and the
// key is replaced here by what the frame already holds. A page pixel is
//     page = key * kept + ink * (1 - kept)
// in each channel, with a `kept` of its own for each: the coverage of coloured
// text. The ink is not known, but the strongest difference from the key among
// the pixels around is the ink of a stroke at full coverage. A faint colour that
// two neighbours share is a veil: it lets the ground through as a wash of white
// or black of that strength would, beside a letter as well as far from it, and
// the letters on it are read against it. A label on a button can have an ink near
// the key: a pixel with one strong colour around and beside it lies on paint, and
// nothing is seen through it.
static const float KEYED_FULL = 0.25;
// A veil is this faint; from there on it is taken more and more for paint.
static const float VEIL_FAINT = 0.12;
static const float VEIL_NONE = 0.30;

struct KeyedSpriteVertexOutput {
    nointerpolation uint sprite_id: TEXCOORD0;
    nointerpolation float3 key: TEXCOORD1;
    float4 position: SV_Position;
    float4 clip_distance: SV_ClipDistance;
};

struct KeyedSpriteFragmentInput {
    nointerpolation uint sprite_id: TEXCOORD0;
    nointerpolation float3 key: TEXCOORD1;
    float4 position: SV_Position;
};

float3 on_key(float4 page, float3 key) {
    return page.rgb + key * (1.0 - page.a);
}

float strongest(float3 v) {
    return max(v.r, max(v.g, v.b));
}

bool same_level(float3 a, float3 b) {
    return strongest(abs(a - b)) < 0.5 / 255.0;
}

// The ground this frame of the page was painted on: the page follows a change of
// theme a few frames after the window (`gpui::page_ground`).
float3 ground_of(PolychromeSprite sprite) {
    float3 now = sprite.wash.rgb;
    uint packed = uint(sprite.wash.a);
    float3 before = float3((packed >> 16) & 255u, (packed >> 8) & 255u, packed & 255u) / 255.0;
    int2 last = int2(sprite.tile.bounds.size) - 1;
    int votes = 0;
    [unroll]
    for (int i = 0; i < 9; i++) {
        int2 texel = int2(sprite.tile.bounds.origin) + last * int2(i % 3, i / 3) / 2;
        float4 page = t_sprite.Load(int3(texel, 0));
        votes += same_level(page.rgb, before) ? 1 : 0;
        votes -= same_level(page.rgb, now) ? 1 : 0;
    }
    return votes > 0 ? before : now;
}

KeyedSpriteVertexOutput keyed_sprite_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    PolychromeSpriteVertexOutput sprite = polychrome_sprite_vertex(vertex_id, instance_id);
    KeyedSpriteVertexOutput output;
    output.sprite_id = sprite.sprite_id;
    output.key = ground_of(poly_sprites[sprite.sprite_id]);
    output.position = sprite.position;
    output.clip_distance = sprite.clip_distance;
    return output;
}

float veiled(float off) {
    return saturate((VEIL_NONE - off) / (VEIL_NONE - VEIL_FAINT));
}

// What `page` can keep of the key at most: no ink is darker than black or
// lighter than white.
float3 most_kept(float3 page, float3 key) {
    return saturate(min(page / max(key, 1.0 / 255.0), (1.0 - page) / max(1.0 - key, 1.0 / 255.0)));
}

SubpixelSpriteFragmentOutput keyed_sprite_fragment(KeyedSpriteFragmentInput input) {
    input.position.xy += global_origin;
    PolychromeSprite sprite = poly_sprites[input.sprite_id];
    float3 key = input.key;
    float2 local_position = untransform(input.position.xy, sprite.transformation);
    float3 page = on_key(tile_texel(local_position, sprite.bounds, sprite.tile), key);

    SubpixelSpriteFragmentOutput output;
    output.foreground = float4(0.0, 0.0, 0.0, 0.0);
    output.alpha = float4(1.0, 1.0, 1.0, 1.0);
    float off = strongest(abs(page - key));
    if (off < 0.5 / 255.0) {
        return output;
    }

    int2 tile_first = int2(sprite.tile.bounds.origin);
    int2 tile_last = int2(sprite.tile.bounds.size) - 1;
    int2 at = int2(floor((local_position - sprite.bounds.origin)
        / sprite.bounds.size * float2(sprite.tile.bounds.size)));
    float3 around[21];
    float3 under = key;
    float faintest = 9.0;
    float inkiest = 0.0;
    bool lone = true;
    [unroll]
    for (int i = 0; i < 21; i++) {
        int column = i % 7;
        int2 texel = tile_first + clamp(at + int2(column - 3, i / 7 - 1), int2(0, 0), tile_last);
        around[i] = on_key(t_sprite.Load(int3(texel, 0)), key);
        float near_off = strongest(abs(around[i] - key));
        inkiest = max(inkiest, near_off);
        if (column > 0 && same_level(around[i], around[max(i, 1) - 1])) {
            if (near_off <= VEIL_NONE && near_off < faintest) {
                faintest = near_off;
                under = around[i];
            }
            lone = lone && !((i == 10 || i == 11) && same_level(around[i], page));
        }
    }
    if (!lone) {
        under = page;
    }
    float3 rows[6];
    [unroll]
    for (int n = 0; n < 6; n++) {
        int2 texel = at + int2((n % 3 - 1) * 5, n < 3 ? -6 : 6);
        rows[n] = on_key(
            t_sprite.Load(int3(tile_first + clamp(texel, int2(0, 0), tile_last), 0)), key);
    }
    int painted = 0;
    int faint = 0;
    float3 paint = key;
    [unroll]
    for (int r = 0; r < 6; r++) {
        faint += strongest(abs(rows[r] - key)) <= VEIL_NONE ? 1 : 0;
        int equal = 0;
        [unroll]
        for (int q = r + 1; q < 6; q++) {
            equal += same_level(rows[q], rows[r]) ? 1 : 0;
        }
        if (equal + 1 > painted && strongest(abs(rows[r] - key)) > VEIL_NONE) {
            painted = equal + 1;
            paint = rows[r];
        }
    }
    // The next line of a console may be filled as well: paint that the pixel
    // lies on is seen between the strokes too, or on both sides of a bar.
    bool beside = false;
    bool near = false;
    [unroll]
    for (int b = 0; b < 21; b++) {
        bool same = same_level(around[b], paint);
        near = near || same;
        beside = beside || (same && b / 7 == 1);
    }
    bool over = same_level(rows[0], paint) || same_level(rows[1], paint) || same_level(rows[2], paint);
    bool below = same_level(rows[3], paint) || same_level(rows[4], paint) || same_level(rows[5], paint);
    bool on_paint = painted >= 3 && faint <= 1 && (beside || (near && over && below));
    // A strong colour of more than one pixel hides the ground by itself.
    if (on_paint || (!lone && off > VEIL_NONE)) {
        output.foreground = float4(page, 1.0);
    }
    float3 ink = float3(KEYED_FULL, KEYED_FULL, KEYED_FULL);
    [unroll]
    for (int k = 0; k < 21; k++) {
        ink = max(ink, abs(around[k] - under));
    }
    float3 most = most_kept(page, key);
    float3 kept = most_kept(under, key) * veiled(strongest(abs(under - key)))
        * (1.0 - saturate(abs(page - under) / ink));
    // With no ink around, what is neither flat nor the key is the rim of a veil,
    // and keeps as much as the veil does.
    kept = min(max(kept, most * veiled(inkiest)), most);
    kept *= 1.0 - output.foreground.a;

    float distance = quad_sdf(local_position, sprite.bounds, sprite.corner_radii);
    float coverage = sprite.opacity * saturate(0.5 - distance)
        * corner_clip_coverage(sprite.corner_clip, input.position.xy);
    // A keyed feed can bring a two-texel margin with each scanline.
    // Read from this frame, including a cropped or stretched old frame.
    // R holds linear distance, G/B the interval occupied by floating UI.
    [branch]
    if (sprite.pattern.x < 0.0 && tile_last.x >= 1) {
        int3 origin = int3(tile_first.x, tile_first.y + at.y, 0);
        float3 tag = t_sprite.Load(origin).rgb * 255.0;
        [branch]
        if (all(abs(tag - float3(17.0, 143.0, 219.0)) < 0.5)) {
            if (at.x < 2) {
                output.foreground = 0.0;
                return output;
            }
            float3 strip = t_sprite.Load(origin + int3(1, 0, 0)).rgb;
            float2 span = round(strip.gb * 255.0);
            // The 4 CSS px outer gap and 11 px track put the inner edge
            // of the inset scrollbar thumb within 20 texels up to 150% DPI.
            bool control = at.x >= span.x * 16.0 && (span.y == 255.0 || at.x < span.y * 16.0);
            if (!control && at.x <= tile_last.x - 20)
                coverage *= smoothstep(0.0, 1.0, strip.r);
        }
    }
    float solid = coverage * (1.0 - min(kept.r, min(kept.g, kept.b)));
    output.foreground = float4((page - key * kept) * coverage, solid);
    output.alpha = float4(1.0 - coverage * (1.0 - kept), 1.0 - solid);
    return output;
}

/*
**
**              Backdrop blur (KaminIDE patch)
**
** Цепочка даунсемплов кадра под областью + финальный композит с маской
** скруглённых углов. Один шейдер обслуживает оба типа проходов: blur_pass=1 —
** даунсемпл (tent-фильтр 9 тапов, билинейная выборка), blur_pass=0 — композит
** в бэкбуфер (та же выборка + SDF-маска углов).
*/

struct BlurQuad {
    Bounds bounds;        // целевой прямоугольник в текущем вьюпорте (device px)
    Bounds content_mask;
    Corners corner_radii;
    float2 src_origin;    // uv начала области в сэмплируемой текстуре
    float2 src_scale;     // uv размер области
    float2 texel;         // 1/размер сэмплируемой текстуры
    float blur_pass;      // 1 = даунсемпл, 0 = композит фона,
                          // 2 = даунсемпл с прозрачностью, 3 = композит группы
    float pad;            // при blur_pass == 3 — прозрачность группы
    uint blend_mode;      // режим смешивания группы с кадром (0 — обычный)
    uint poly_count;      // вершин обрезающего многоугольника (0 — не обрезать)
    float2 pad2;          // x > 0.5 — есть маска-изображение (t3)
    float4 poly[4];       // вершины парами: (x0, y0, x1, y1)
    float4 mask_rect;     // плитка маски: угол x, y + размер w, h (device px)
    float4 mask_clip;     // коробка окраски маски; нулевой размер — нет клипа
    float4 proj[3];       // KaminIDE: обратная гомография плоскости; proj[2].w > 0.5 — вкл.
    float4 source_rect;   // KaminIDE: целочисленная область текстуры группы
    float4 backdrop_rect; // KaminIDE: область копии подложки
};

StructuredBuffer<BlurQuad> blur_quads: register(t1);
// KaminIDE patch: копия кадра — цвет назначения для формул смешивания.
Texture2D<float4> t_backdrop: register(t2);
// KaminIDE patch: маска-изображение группы (`mask-image`) — альфа гасит буфер.
Texture2D<float4> t_maskimg: register(t3);

// KaminIDE patch: расстояние со знаком до многоугольника (`clip-path`).
//
// Прямоугольная маска со скруглением берёт круг и вставку, но не звезду и не
// стрелку. Знак даёт проверка пересечений, модуль — ближайшее ребро; вместе
// это край, который можно сгладить, а не ступенька.
float poly_sdf(float4 poly[4], uint n, float2 p) {
    float2 first = poly[0].xy;
    float d = dot(p - first, p - first);
    float sign_acc = 1.0;
    for (uint i = 0u; i < n; i++) {
        uint j = (i + n - 1u) % n;
        float2 vi = (i % 2u == 0u) ? poly[i / 2u].xy : poly[i / 2u].zw;
        float2 vj = (j % 2u == 0u) ? poly[j / 2u].xy : poly[j / 2u].zw;
        float2 e = vj - vi;
        float2 w = p - vi;
        float2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 0.0001), 0.0, 1.0);
        d = min(d, dot(b, b));
        bool3 c = bool3(p.y >= vi.y, p.y < vj.y, e.x * w.y > e.y * w.x);
        if (all(c) || all(!c)) {
            sign_acc = -sign_acc;
        }
    }
    return sign_acc * sqrt(d);
}

// KaminIDE patch: формулы смешивания CSS.
//
// Аппаратный блендер считает по одной формуле на состояние и знает лишь
// умножение, обратное умножение, минимум и максимум. Остальные режимы CSS
// требуют читать цвет назначения — здесь он есть, поэтому считаются все.
float blend_channel(uint mode, float cb, float cs) {
    switch (mode) {
        case 1u: return cb * cs;                        // multiply
        case 2u: return cb + cs - cb * cs;              // screen
        case 3u: return min(cb, cs);                    // darken
        case 4u: return max(cb, cs);                    // lighten
        case 5u:                                        // overlay = hard-light наоборот
            return cb <= 0.5 ? 2.0 * cb * cs : 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs);
        case 6u:                                        // color-dodge
            if (cb <= 0.0) return 0.0;
            if (cs >= 1.0) return 1.0;
            return min(1.0, cb / (1.0 - cs));
        case 7u:                                        // color-burn
            if (cb >= 1.0) return 1.0;
            if (cs <= 0.0) return 0.0;
            return 1.0 - min(1.0, (1.0 - cb) / cs);
        case 8u:                                        // hard-light
            return cs <= 0.5 ? 2.0 * cs * cb : 1.0 - 2.0 * (1.0 - cs) * (1.0 - cb);
        case 9u: {                                      // soft-light
            float d = cb <= 0.25 ? ((16.0 * cb - 12.0) * cb + 4.0) * cb : sqrt(cb);
            return cs <= 0.5 ? cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb)
                             : cb + (2.0 * cs - 1.0) * (d - cb);
        }
        case 10u: return abs(cb - cs);                  // difference
        case 11u: return cb + cs - 2.0 * cb * cs;       // exclusion
        default: return cs;
    }
}

float blend_lum(float3 c) {
    return dot(c, float3(0.3, 0.59, 0.11));
}

/// Вернуть цвету заданную светлоту, не выходя за пределы диапазона.
float3 blend_set_lum(float3 c, float l) {
    c += l - blend_lum(c);
    float lo = min(c.r, min(c.g, c.b));
    float hi = max(c.r, max(c.g, c.b));
    float lum = blend_lum(c);
    if (lo < 0.0) {
        c = lum + (c - lum) * lum / max(lum - lo, 1e-5);
    }
    if (hi > 1.0) {
        c = lum + (c - lum) * (1.0 - lum) / max(hi - lum, 1e-5);
    }
    return c;
}

float blend_sat(float3 c) {
    return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
}

/// Вернуть цвету заданную насыщенность, сохранив порядок каналов.
float3 blend_set_sat(float3 c, float sat) {
    float lo = min(c.r, min(c.g, c.b));
    float hi = max(c.r, max(c.g, c.b));
    if (hi <= lo) {
        return float3(0.0, 0.0, 0.0);
    }
    return (c - lo) * sat / (hi - lo);
}

/// Несмешиваемые режимы: они берут у сторон целые характеристики цвета —
/// тон, насыщенность или светлоту, — а не считают канал за каналом.
float3 blend_nonseparable(uint mode, float3 cb, float3 cs) {
    switch (mode) {
        case 12u: return blend_set_lum(blend_set_sat(cs, blend_sat(cb)), blend_lum(cb));
        case 13u: return blend_set_lum(blend_set_sat(cb, blend_sat(cs)), blend_lum(cb));
        case 14u: return blend_set_lum(cs, blend_lum(cb));
        default:  return blend_set_lum(cb, blend_lum(cs));
    }
}

struct BlurVertexOutput {
    nointerpolation uint quad_id: TEXCOORD0;
    float4 position: SV_Position;
    float2 uv: POSITION;
    float4 clip_distance: SV_ClipDistance;
};

struct BlurFragmentInput {
    nointerpolation uint quad_id: TEXCOORD0;
    float4 position: SV_Position;
    float2 uv: POSITION;
};

BlurVertexOutput blur_vertex(uint vertex_id: SV_VertexID, uint quad_id: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    BlurQuad q = blur_quads[quad_id];
    BlurVertexOutput output;
    output.position = to_device_position(unit_vertex, q.bounds);
    output.uv = q.src_origin + unit_vertex * q.src_scale;
    output.quad_id = quad_id;
    output.clip_distance = distance_from_clip_rect(unit_vertex, q.bounds, q.content_mask);
    return output;
}

// KaminIDE patch: цветовые функции `backdrop-filter` (filter-effects-1
// §«Supported filter functions»: все — аффинные матрицы 4×5 над НЕумноженным
// RGBA). Строки множителей едут в poly[0..3], сдвиги — в mask_rect: у
// проходов подложки многоугольника и маски-изображения нет. Выход —
// НЕумноженный цвет с альфой (блендер пайплайна — SRC_ALPHA).
float4 backdrop_matrix(BlurQuad q, float4 c) {
    float3 rgb = c.a > 0.0 ? c.rgb / c.a : float3(0.0, 0.0, 0.0);
    float4 u = float4(rgb, c.a);
    return saturate(float4(dot(q.poly[0], u), dot(q.poly[1], u),
                           dot(q.poly[2], u), dot(q.poly[3], u)) + q.mask_rect);
}

// KaminIDE patch: tap of the backdrop-filter blur (passes 0 and 1). Filter
// Effects 2 §backdrop-filter clips the backdrop to the border box and Blink
// blurs it with SkTileMode::kMirror (cc RenderSurfaceFilters backdrop
// bounds): taps beyond the source region reflect back into it instead of
// reading neighbouring frame pixels. Group blurs (pass 2) are unchanged.
float4 blur_tap(BlurQuad q, float2 uv, float2 off) {
    float2 u = uv + off;
    if (q.blur_pass < 1.5) {
        float2 lo = q.src_origin;
        float2 hi = q.src_origin + q.src_scale;
        u = u < lo ? 2.0 * lo - u : u;
        u = u > hi ? 2.0 * hi - u : u;
        float2 h = min(0.5 * q.texel, 0.5 * (hi - lo));
        u = clamp(u, lo + h, hi - h);
    }
    if (q.source_rect.z > 0.0) {
        // KaminIDE patch: выбираем период WRAP, ближайший к области группы.
        // У шва кадра оставляем полупиксель за границей: BORDER должен
        // смешать прозрачный край с первым/последним пикселем группы.
        float2 center = (q.source_rect.xy + 0.5 * q.source_rect.zw) * q.texel;
        float2 period = floor(u - center + 0.5);
        float2 local = ((u - period) / q.texel - q.source_rect.xy) / q.source_rect.zw;
        u = float2(q.source_rect.z == round(1.0 / q.texel.x) ? u.x : local.x,
                   q.source_rect.w == round(1.0 / q.texel.y) ? u.y : local.y);
    }
    return t_sprite.Sample(s_sprite, u);
}

// KaminIDE patch: texel of a group's retained image at frame point p. The image
// is the integer rectangle source_rect of the frame, stored in an atlas page at
// src_origin; outside the rectangle the image is transparent.
float4 group_texel(BlurQuad q, float2 p) {
    int2 local = int2(floor(p) - q.source_rect.xy);
    if (any(local < 0) || any(local >= int2(q.source_rect.zw))) {
        return float4(0.0, 0.0, 0.0, 0.0);
    }
    return t_sprite.Load(int3(local + int2(q.src_origin), 0));
}

// KaminIDE patch: premultiplied source of a group composite at frame point p:
// the retained image (or its plane through H^-1) under the rounded, polygon,
// clip and mask-image coverage and the group opacity. Shared by blur_fragment
// (blend modes mixed in the shader against a backdrop copy) and
// group_tiles_fragment (a run of composites in one pass, no copies).
// `in_loop` (a literal): the mask image is read at level 0 instead of by the
// derivatives, which a loop with a varying count has none of; every texture
// has one level (MipLevels 1), so the texel is the same.
float4 group_source_with(BlurQuad q, float2 p, bool in_loop) {
    float4 src;
    // KaminIDE patch: plane of a 3D rendering context — map the frame
    // pixel back through the inverse homography (perspective-correct
    // sampling, css-transforms-2 §3d-transform-rendering); behind the
    // eye or outside the buffer nothing is drawn.
    if (q.proj[2].w > 0.5) {
        float3 sp = float3(p, 1.0);
        float3 h = float3(dot(q.proj[0].xyz, sp), dot(q.proj[1].xyz, sp),
                          dot(q.proj[2].xyz, sp));
        float2 rp = h.z > 1e-6 ? h.xy / h.z : float2(-1.0, -1.0);
        float2 ruv = rp * q.texel;
        // Nearest texel: the raster map is the plane's tangent affine, so
        // texels stay ~1:1 with frame pixels; a bilinear tap would blur
        // every edge already antialiased in the buffer a second time.
        src = (h.z > 1e-6 && all(ruv >= 0.0) && all(ruv < 1.0))
            ? group_texel(q, rp)
            : float4(0.0, 0.0, 0.0, 0.0);
        // KaminIDE patch: a live group (proj[1].w) moves its whole buffer
        // by a transform that is no texel grid; as a compositor layer it is
        // filtered: the four texels around rp, weighted (premultiplied).
        if (q.proj[1].w > 0.5 && h.z > 1e-6) {
            float2 c = rp - 0.5;
            float2 w = frac(c);
            float2 b = floor(c) + 0.5;
            float4 top = lerp(group_texel(q, b), group_texel(q, b + float2(1.0, 0.0)), w.x);
            float4 bottom = lerp(group_texel(q, b + float2(0.0, 1.0)), group_texel(q, b + float2(1.0, 1.0)), w.x);
            src = lerp(top, bottom, w.y);
        }
    } else {
        src = group_texel(q, p);
    }
    // A transparent texel stays transparent under every coverage below. Only
    // in the loop (no gradient sampling follows a per-pixel branch there).
    if (in_loop && !any(src)) {
        return src;
    }
    float distance = quad_sdf(p, q.bounds, q.corner_radii);
    float corner = saturate(0.5 - distance);
    // KaminIDE patch: rounded composite (clip-path `round`) — the same
    // 8-bit coverage a rounded quad reaches the blend stage with.
    if (any(float4(q.corner_radii.top_left, q.corner_radii.top_right,
                   q.corner_radii.bottom_right, q.corner_radii.bottom_left) > 0.0)) {
        corner = round(corner * 255.0) / 255.0;
    }
    float mask = corner * q.pad;
    // KaminIDE patch: bit 16 of poly_count inverts the polygon clip
    // (border ring outside the inner contour, 1 - coverage).
    uint poly_n = q.poly_count & 15u;
    if (poly_n >= 3u) {
        float pd = poly_sdf(q.poly, poly_n, p);
        if (q.proj[0].w > 0.5) {
            // KaminIDE patch: BSP piece of a 3D plane - cut edges are hard
            // (viz draws split polygons without edge AA): two pieces meeting
            // on a cut must not both fade and let the backdrop through.
            mask *= pd <= 0.0 ? 1.0 : 0.0;
        } else {
            float poly_cover = saturate(0.5 - pd);
            mask *= (q.poly_count & 16u) != 0u ? 1.0 - poly_cover : poly_cover;
        }
    }
    // Маска-изображение: плитка лежит от угла коробки своим размером и
    // повторяется по обеим осям (`mask-repeat: repeat` — начальное
    // значение css-masking); запрет мощения пооосный (pad2.y: бит 0 —
    // x, бит 1 — y) — за краем первой плитки маска пуста. Гасится вся
    // картинка, альфа её умножена.
    // Коробка окраски (`mask-clip`) и старый `clip: rect` режут группу
    // и БЕЗ маски-изображения: вне коробки картинка пуста.
    if (q.mask_clip.z > 0.0 && (
        p.x < q.mask_clip.x ||
        p.x >= q.mask_clip.x + q.mask_clip.z ||
        p.y < q.mask_clip.y ||
        p.y >= q.mask_clip.y + q.mask_clip.w)) {
        mask = 0.0;
    }
    if (q.pad2.x > 0.5) {
        float2 mt = (p - q.mask_rect.xy) / q.mask_rect.zw;
        uint norep = uint(q.pad2.y + 0.5);
        uint turn = (norep >> 3u) & 3u;
        if (turn == 1u) { mt = float2(mt.y, 1.0 - mt.x); }
        if (turn == 2u) { mt = 1.0 - mt; }
        if (turn == 3u) { mt = float2(1.0 - mt.y, mt.x); }
        float inside = 1.0;
        if ((norep & 1u) && (mt.x < 0.0 || mt.x >= 1.0)) { inside = 0.0; }
        if ((norep & 2u) && (mt.y < 0.0 || mt.y >= 1.0)) { inside = 0.0; }
        float4 mc;
        if (in_loop) {
            mc = t_maskimg.SampleLevel(s_sprite, frac(mt), 0.0);
        } else {
            mc = t_maskimg.Sample(s_sprite, frac(mt));
        }
        // Светимость (`mask-mode: luminance`, бит 2): цвет уже умножен
        // на альфа, поэтому взвешенная сумма сразу равна lum * a.
        float mval = (norep & 4u)
            ? dot(mc.rgb, float3(0.2126, 0.7152, 0.0722))
            : mc.a;
        mask *= inside * mval;
    }
    src *= mask;
    return src;
}

float4 group_source(BlurQuad q, float2 p) {
    return group_source_with(q, p, false);
}

// KaminIDE patch: premultiplied source `src` of blend mode `mode` (not normal)
// composited over the premultiplied destination `dst` (Compositing 1 §5.8:
// the mixed colour shows only where both sides are opaque). The CSS formulas
// take colour that is not multiplied, so both sides are divided by their alpha
// first and the result is multiplied back as a whole.
float4 composite_mix(uint mode, float4 src, float4 dst) {
    // Compositing 2 §9.1.15: plus-lighter adds premultiplied RGBA.
    // This Porter-Duff operator does not use the source-over blend formula.
    if (mode == 16u) {
        return saturate(src + dst);
    }
    float3 cs = src.a > 0.0 ? src.rgb / src.a : float3(0.0, 0.0, 0.0);
    float3 cb = dst.a > 0.0 ? dst.rgb / dst.a : float3(0.0, 0.0, 0.0);
    float3 mixed;
    if (mode >= 12u) {
        mixed = blend_nonseparable(mode, cb, cs);
    } else {
        mixed = float3(
            blend_channel(mode, cb.r, cs.r),
            blend_channel(mode, cb.g, cs.g),
            blend_channel(mode, cb.b, cs.b));
    }
    float3 co = (1.0 - dst.a) * src.a * cs
              + dst.a * src.a * mixed
              + (1.0 - src.a) * dst.a * cb;
    return float4(co, src.a + dst.a * (1.0 - src.a));
}

float4 blur_fragment(BlurFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    BlurQuad q = blur_quads[input.quad_id];
    float2 t = q.texel;
    // KaminIDE patch: Gaussian of a group: filter-effects-1 blur() with standard
    // deviation σ ≤ 4 px. poly holds the one-sided weights w[0..15]; outside
    // source_rect the filter input is transparent black. blur_pass 6: the whole
    // (2r+1)² kernel in one pass (small r, no intermediate target);
    // blur_pass 5: one separable pass along pad2.
    if (q.blur_pass > 5.5) {
        int2 p = int2(floor(input.position.xy)) + int2(q.src_origin);
        int r = int(q.pad);
        int2 lo = int2(q.source_rect.xy);
        int2 hi = lo + int2(q.source_rect.zw);
        // Unrolled to the largest single-pass radius (4): constant tap indices keep
        // the weights in registers instead of reloading the instance per tap. Taps
        // beyond r are skipped, so the sum and its order equal the r-bounded loop.
        float w[5] = { q.poly[0][0], q.poly[0][1], q.poly[0][2], q.poly[0][3], q.poly[1][0] };
        float4 g = float4(0.0, 0.0, 0.0, 0.0);
        [unroll] for (int j = -4; j <= 4; j++) {
            if (abs(j) <= r) {
                float wj = w[abs(j)];
                [unroll] for (int k = -4; k <= 4; k++) {
                    int2 s = p + int2(k, j);
                    if (abs(k) <= r && all(s >= lo) && all(s < hi)) {
                        g += (w[abs(k)] * wj) * t_sprite.Load(int3(s, 0));
                    }
                }
            }
        }
        return g;
    }
    if (q.blur_pass > 4.5) {
        int2 p = int2(floor(input.position.xy)) + int2(q.src_origin);
        int2 dir = int2(q.pad2);
        int r = int(q.pad);
        int2 lo = int2(q.source_rect.xy);
        int2 hi = lo + int2(q.source_rect.zw);
        // Unrolled to the largest tap count (15), as in pass 6.
        float4 g = float4(0.0, 0.0, 0.0, 0.0);
        [unroll] for (int k = -15; k <= 15; k++) {
            int2 s = p + dir * k;
            if (abs(k) <= r && all(s >= lo) && all(s < hi)) {
                g += q.poly[abs(k) >> 2][abs(k) & 3] * t_sprite.Load(int3(s, 0));
            }
        }
        return g;
    }
    // KaminIDE patch: подложка без размытия (blur_pass 4) — копия кадра
    // один в один, матрица, маска скруглений и прозрачность элемента (pad).
    // Стоит ДО ветки групп (blur_pass > 2.5).
    if (q.blur_pass > 3.5) {
        float4 backdrop = t_sprite.Sample(s_sprite, input.uv);
        float4 o = backdrop_matrix(q, backdrop);
        float distance = quad_sdf(input.position.xy, q.bounds, q.corner_radii);
        float alpha = o.a * saturate(0.5 - distance) * q.pad;
        if (backdrop.a == 1.0) {
            // Compositing 1 §5.1: source-over onto an opaque backdrop is a
            // weighted sum with opaque output. D3D11 §17.5 permits UNORM
            // blend precision; compute in float to avoid weighting colors
            // with quantized alpha (0.5 becomes 128/255).
            return float4(lerp(backdrop.rgb, o.rgb, alpha), 1.0);
        }
        return float4(o.rgb, alpha);
    }
    // KaminIDE patch: композит буфера группы. Картинка уже готова — её
    // нельзя размазывать, поэтому выборка одна, а маска скруглений и
    // прозрачность группы гасят и цвет, и альфу (цвет премультиплирован).
    if (q.blur_pass > 2.5) {
        float4 src = group_source(q, input.position.xy);
        if (q.blend_mode == 0u) {
            return src;
        }
        // Цвет назначения — копия кадра под группой.
        float4 dst = t_backdrop.Load(int3(int2(floor(input.position.xy) - q.backdrop_rect.xy), 0));
        return composite_mix(q.blend_mode, src, dst);
    }
    // Tent 3x3: с билинейкой и каскадом /2 → мягкое размытие без колец.
    float4 c = blur_tap(q, input.uv, float2(0.0, 0.0)) * 0.25;
    c += blur_tap(q, input.uv, float2(-t.x, 0.0)) * 0.125;
    c += blur_tap(q, input.uv, float2( t.x, 0.0)) * 0.125;
    c += blur_tap(q, input.uv, float2(0.0, -t.y)) * 0.125;
    c += blur_tap(q, input.uv, float2(0.0,  t.y)) * 0.125;
    c += blur_tap(q, input.uv, float2(-t.x, -t.y)) * 0.0625;
    c += blur_tap(q, input.uv, float2( t.x, -t.y)) * 0.0625;
    c += blur_tap(q, input.uv, float2(-t.x,  t.y)) * 0.0625;
    c += blur_tap(q, input.uv, float2( t.x,  t.y)) * 0.0625;
    if (q.blur_pass < 0.5) {
        float distance = quad_sdf(input.position.xy, q.bounds, q.corner_radii);
        float mask = saturate(0.5 - distance);
        if (q.pad2.x > 0.5) {
            // Размытие + цветовые функции: подложка непрозрачна (каскад
            // ставит a = 1), матрица — поверх размытого.
            float4 o = backdrop_matrix(q, float4(c.rgb, 1.0));
            c = float4(o.rgb, o.a * mask);
        } else {
            c = float4(c.rgb * mask, mask);
        }
    } else if (q.blur_pass < 1.5) {
        // Фон непрозрачен по определению: копия кадра.
        c.a = 1.0;
    }
    // KaminIDE patch: у группы прозрачность — часть картинки (режим 2),
    // поэтому её оставляем как есть.
    return c;
}

/*
**
**              Frame clear
**
*/

// KaminIDE patch: the frame clear is drawn as a target-covering strip with
// blending off instead of ClearRenderTargetView. On Intel Iris Xe the
// hardware clear is not reliably ordered before the draws that follow it:
// single pixels of later primitives come out wrong (see `quad_clear.rs`).
struct ClearColor {
    float4 color;
};

StructuredBuffer<ClearColor> clear_colors: register(t1);

struct ClearVertexOutput {
    float4 position: SV_Position;
    nointerpolation float4 color: COLOR;
};

ClearVertexOutput clear_vertex(uint vertex_id: SV_VertexID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    ClearVertexOutput output;
    output.position = float4(unit_vertex.x * 2.0 - 1.0, 1.0 - unit_vertex.y * 2.0, 0.0, 1.0);
    output.color = clear_colors[0].color;
    return output;
}

float4 clear_fragment(ClearVertexOutput input): SV_Target {
    return input.color;
}

// KaminIDE patch: a run of group composites in one pass (`group_tiles`).
//
// blur_quads[0] is the cover: bounds = the run's rectangle, src_origin = the
// tile grid's corner, poly_count = tiles per row, blend_mode = where the
// drawn spans start in tile_lists. Composites are
// blur_quads[1..]. tile_lists holds the first entry of every tile (one more
// than the tiles, the last is the end), then composite indices, each tile's in
// document order. Every pixel starts from the backdrop copy and applies the
// composites covering it in order, rounding to the 8-bit target after every
// step: the canonical group arithmetic (design.md), the frame the copy path
// writes composite by composite.
#define GROUP_TILE 16.0
StructuredBuffer<uint> tile_lists: register(t4);

// The pixels the composite's own draw covers: its rectangle with vertices on
// the rasterizer's 1/256 grid (D3D11 §15.13: top-left rule) and the content
// mask the clip distances keep (§15.4: kept at distance >= 0).
bool composite_covers(BlurQuad q, float2 c) {
    float2 lo = round(q.bounds.origin * 256.0) / 256.0;
    float2 hi = round((q.bounds.origin + q.bounds.size) * 256.0) / 256.0;
    float2 mlo = q.content_mask.origin;
    float2 mhi = mlo + q.content_mask.size;
    return all(c >= lo) && all(c < hi) && all(c >= mlo) && all(c <= mhi);
}

// Instance i draws span i of the pass (`group_tiles::bins::spans`): a row of
// tiles that list a composite, its x, y, width and height at
// tile_lists[cover.blend_mode + 4i]. Tiles listing nothing are not drawn.
BlurVertexOutput group_tiles_vertex(uint vertex_id: SV_VertexID, uint span: SV_InstanceID) {
    float2 unit_vertex = float2(float(vertex_id & 1u), 0.5 * float(vertex_id & 2u));
    uint at = blur_quads[0].blend_mode + 4u * span;
    Bounds rect = blur_quads[0].bounds;
    rect.origin = float2(float(tile_lists[at]), float(tile_lists[at + 1u]));
    rect.size = float2(float(tile_lists[at + 2u]), float(tile_lists[at + 3u]));
    BlurVertexOutput output;
    output.position = to_device_position(unit_vertex, rect);
    output.uv = unit_vertex;
    output.quad_id = 0u;
    output.clip_distance = float4(1.0, 1.0, 1.0, 1.0);
    return output;
}

float4 group_tiles_fragment(BlurFragmentInput input): SV_Target {
    float2 c = input.position.xy;
    BlurQuad cover = blur_quads[0];
    float4 dst = t_backdrop.Load(int3(int2(floor(c)), 0));
    uint2 tile = uint2(floor((c - cover.src_origin) / GROUP_TILE));
    uint t = tile.y * cover.poly_count + tile.x;
    uint end = tile_lists[t + 1u];
    float2 p = c + global_origin;
    for (uint i = tile_lists[t]; i < end; i++) {
        BlurQuad q = blur_quads[tile_lists[i]];
        if (!composite_covers(q, c)) {
            continue;
        }
        float4 src = group_source_with(q, p, true);
        float4 o = q.blend_mode == 0u ? src + dst * (1.0 - src.a) : composite_mix(q.blend_mode, src, dst);
        dst = round(saturate(o) * 255.0) / 255.0;
    }
    return dst;
}

// KaminIDE patch: the quad's colour through its rounded clip. Elliptical quads
// hand the blender premultiplied colour (`blend_source`), the others straight
// alpha; a quad without a clip keeps its exact bytes.
float4 quad_clipped(Quad quad, float4 color, float2 device_position) {
    if (quad.corner_clip == 0u) {
        return color;
    }
    float clip = corner_clip_coverage(quad.corner_clip, device_position);
    return quad.ellipse.on != 0u ? color * clip : float4(color.rgb, color.a * clip);
}

// KaminIDE patch: two programs over one quad instance buffer. Plain quads never
// carry the analytic stop loop or the t5/t6 gradient buffers; the renderer
// draws runs of analytic-gradient quads with quad_gradient_fragment only.
float4 quad_fragment(QuadFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    Quad quad = quads[input.quad_id];
    // KaminIDE patch: from here on, work in the quad's own coordinates.
    float2 local_position = untransform(input.position.xy, quad.transformation);
    float4 background_color = gradient_color(quad.background, local_position, quad.bounds,
    input.background_solid, input.background_color0, input.background_color1);
    return quad_clipped(quad, quad_fragment_impl(quad, local_position, background_color, input.border_color),
        input.position.xy);
}
QuadVertexOutput quad_gradient_vertex(uint vertex_id: SV_VertexID, uint instance_id: SV_InstanceID) {
    return quad_vertex(vertex_id, instance_id);
}
float4 quad_gradient_fragment(QuadFragmentInput input): SV_Target {
    input.position.xy += global_origin;
    Quad quad = quads[input.quad_id];
    float2 local_position = untransform(input.position.xy, quad.transformation);
    float4 background_color = analytic_gradient(quad.background.stop_count, local_position, quad.bounds);
    background_color.a *= quad.background.solid.a;
    return quad_clipped(quad, quad_fragment_impl(quad, local_position, background_color, input.border_color),
        input.position.xy);
}
