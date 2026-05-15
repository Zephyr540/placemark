# Estate data

One folder per estate. Everything that belongs to a given estate —
the block boundary KML, any GeoTIFF overlays, future asset folders —
lives inside that estate's folder so things stay organised as the
project grows.

## Layout

```
estates/
├── README.md
├── bake_colors.py              # tool: bakes the palette into a blocks.kmz
├── sannajignekhan/
│   ├── blocks.kmz              # boundary + block polygons (loaded by EstateSelector)
│   ├── blocks.original.kmz.bak # untouched original (delete when no longer needed)
│   └── geotiffs/               # pre-tiled GeoTIFF overlays
│       └── README.md
└── thotlukhan/
    ├── blocks.kmz              # (add when ready)
    └── geotiffs/
        └── README.md
```

## Adding or renaming an estate

1. Create `estates/<id>/`.
2. Drop `blocks.kmz` (or `blocks.kml`) in it.
3. Edit the `ESTATES` array in
   `app/components/estate_selector.tsx` so its `id`, display name,
   and `file: "/estates/<id>/blocks.kmz"` match.
4. Refresh the iframe. HMR will hot-reload the dropdown.

If the KML is freshly authored (random per-feature colours), run
`bake_colors.py` on it once to enforce the project palette:

```bash
cd public/estates
python bake_colors.py <id>/blocks.kmz
```

## GeoTIFF overlays

See `<id>/geotiffs/README.md` for the per-estate tiling convention.
Short version: pre-tile with `gdal2tiles.py` and drop the output
folder under `<id>/geotiffs/<name>/`. The UI loader is not yet wired
up — that's the next task.

## Why `blocks.kmz` and not `<id>.kmz`?

So that the same filename works inside every estate folder. Path
templates in code stay uniform: `/estates/<id>/blocks.kmz`. Drop a
KML by hand, no renaming required.
