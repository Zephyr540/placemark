# GeoTIFF overlays for Sannajignekhan Estate

This folder holds **pre-tiled** XYZ pyramids served as static PNGs by
Vite. The raw GeoTIFFs aren't here on purpose — they live outside
`public/` so Vite doesn't ship them.

## Current layout

```
geotiffs/
└── rgb/                     # native 10 cm/px aerial RGB, z14-21
    ├── 14/{x}/{y}.png
    ├── 15/...
    └── 21/                  # 7.3 cm/px at lat 13.5 — matches source
```

Served at `/estates/sannajignekhan/geotiffs/rgb/{z}/{x}/{y}.png`.
Loaded as an XYZ layer in the EstateSelector toolbar "Imagery" toggle.

## Source GeoTIFFs (kept for re-tiling)

The raw drone outputs (Site3_*.tif and their .aux.xml / .ovr / .msk
sidecars, ~1.7 GB) were moved to:

```
Coffee Planning Software/raw/sannajignekhan/
```

That folder is intentionally **outside** the Vite-served tree so the
app bundle stays small. Keep it around if you ever want to:

- Re-tile at a different zoom range
- Generate a hillshade from the DSM
- Export sub-AOI clips

## Re-tiling

From `placemark-play/public/estates/`:

```bash
python tile_geotiff.py sannajignekhan/geotiffs/rgb 14 21 \
  ../../../../raw/sannajignekhan/Site3_1x1_rgb.tif \
  ../../../../raw/sannajignekhan/Site3_1x2_rgb.tif \
  ../../../../raw/sannajignekhan/Site3_2x1_rgb.tif \
  ../../../../raw/sannajignekhan/Site3_2x2_rgb.tif \
  ../../../../raw/sannajignekhan/Site3_3x1_rgb.tif \
  ../../../../raw/sannajignekhan/Site3_3x2_rgb.tif
```

z=21 is the native source resolution. Going to z=22 just upsamples by
2x and doubles output size for no extra detail.
