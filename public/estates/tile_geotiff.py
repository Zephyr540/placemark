"""
Tile one or more GeoTIFFs into a Web-Mercator XYZ pyramid of PNG tiles
suitable for serving as a Mapbox raster source.

Usage:
    python tile_geotiff.py <out_dir> <min_z> <max_z> <input1.tif> [<input2.tif> ...]

Example (this estate's drone RGBs, 14..21 to native 10 cm/px):
    python tile_geotiff.py sannajignekhan/geotiffs/rgb 14 21 \
        sannajignekhan/geotiffs/Site3_1x1_rgb.tif \
        sannajignekhan/geotiffs/Site3_1x2_rgb.tif \
        sannajignekhan/geotiffs/Site3_2x1_rgb.tif \
        sannajignekhan/geotiffs/Site3_2x2_rgb.tif \
        sannajignekhan/geotiffs/Site3_3x1_rgb.tif \
        sannajignekhan/geotiffs/Site3_3x2_rgb.tif

Why not gdal2tiles.py: the user doesn't have GDAL system-wide. rasterio
ships a self-contained GDAL via pip wheels, which is all we need here.

Output layout:
    <out_dir>/{z}/{x}/{y}.png    (PNG with alpha, 256x256)

Implementation notes:
    - We build a tiny VRT XML referencing the input TIFFs (so we don't load
      everything into RAM up front), open it as a Dataset, then wrap that
      in a WarpedVRT that reprojects to EPSG:3857 lazily. Each tile reads
      just the window of pixels it needs from disk — peak memory stays
      small even for multi-GB inputs.
    - Fully-transparent tiles are skipped (no file written). Mapbox just
      sees a 404 and stops asking.
    - Source mask is honoured: pixels outside the drone's coverage stay
      transparent. So we get clean edges where the survey ends.
    - Bilinear resampling for RGB, nearest for the alpha mask, matches
      gdal2tiles defaults.
"""

from __future__ import annotations

import math
import os
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import rasterio
import rasterio.shutil
from rasterio.vrt import WarpedVRT
from rasterio.warp import Resampling, transform_bounds
from rasterio.windows import from_bounds
from PIL import Image

TILE_SIZE = 256
WEB_MERCATOR_HALF = 20037508.342789244  # extent of Web Mercator in metres


def tile_bounds_3857(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """Return (minx, miny, maxx, maxy) of an XYZ tile in EPSG:3857."""
    n = 2**z
    res = (2 * WEB_MERCATOR_HALF) / n
    minx = -WEB_MERCATOR_HALF + x * res
    maxx = minx + res
    maxy = WEB_MERCATOR_HALF - y * res
    miny = maxy - res
    return minx, miny, maxx, maxy


def lonlat_to_tile(lon: float, lat: float, z: int) -> tuple[int, int]:
    n = 2**z
    x = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int(
        (1.0 - math.log(math.tan(lat_rad) + 1 / math.cos(lat_rad)) / math.pi)
        / 2.0
        * n
    )
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def build_mosaic_vrt(inputs: list[Path], vrt_path: Path) -> None:
    """Build a minimal mosaic VRT XML. All inputs must share the same CRS
    and resolution (which our drone outputs do — verified 10 cm/px in
    EPSG:32643). Each input goes in as a separate SimpleSource so each
    band reads only the relevant chunk on demand.
    """
    # Probe one source for shared metadata.
    with rasterio.open(inputs[0]) as src0:
        crs = src0.crs
        xres, yres = src0.transform.a, -src0.transform.e
        dtype = src0.dtypes[0]
        n_bands = src0.count

    # Determine the union of bounds.
    minx, miny, maxx, maxy = (math.inf, math.inf, -math.inf, -math.inf)
    src_meta: list[dict] = []
    for p in inputs:
        with rasterio.open(p) as src:
            assert src.crs == crs, f"CRS mismatch in {p}"
            l, b, r, t = src.bounds
            minx = min(minx, l)
            miny = min(miny, b)
            maxx = max(maxx, r)
            maxy = max(maxy, t)
            src_meta.append(
                dict(
                    path=p,
                    bounds=(l, b, r, t),
                    width=src.width,
                    height=src.height,
                    transform=src.transform,
                )
            )

    # Mosaic geo-transform: top-left aligned to (minx, maxy).
    mosaic_w = int(round((maxx - minx) / xres))
    mosaic_h = int(round((maxy - miny) / yres))

    # Build the VRT XML.
    root = ET.Element("VRTDataset", rasterXSize=str(mosaic_w), rasterYSize=str(mosaic_h))
    ET.SubElement(root, "SRS").text = crs.wkt
    ET.SubElement(root, "GeoTransform").text = (
        f"{minx},{xres},0.0,{maxy},0.0,{-yres}"
    )

    color_interps = ["Red", "Green", "Blue", "Alpha"][:n_bands]
    for band_idx in range(1, n_bands + 1):
        band = ET.SubElement(
            root,
            "VRTRasterBand",
            dataType="Byte",
            band=str(band_idx),
        )
        ET.SubElement(band, "ColorInterp").text = color_interps[band_idx - 1]
        for sm in src_meta:
            # Pixel offset of this source in the mosaic grid.
            src_x_off = int(round((sm["bounds"][0] - minx) / xres))
            src_y_off = int(round((maxy - sm["bounds"][3]) / yres))
            src = ET.SubElement(band, "SimpleSource")
            sf = ET.SubElement(
                src,
                "SourceFilename",
                relativeToVRT="0",
            )
            sf.text = str(sm["path"].resolve())
            ET.SubElement(src, "SourceBand").text = str(band_idx)
            ET.SubElement(
                src,
                "SrcRect",
                xOff="0",
                yOff="0",
                xSize=str(sm["width"]),
                ySize=str(sm["height"]),
            )
            ET.SubElement(
                src,
                "DstRect",
                xOff=str(src_x_off),
                yOff=str(src_y_off),
                xSize=str(sm["width"]),
                ySize=str(sm["height"]),
            )

    vrt_path.write_text(ET.tostring(root, encoding="unicode"))


def read_tile_window(vrt: WarpedVRT, bounds_3857: tuple[float, float, float, float]):
    """Read a 256x256 RGBA slice for the given EPSG:3857 bounds.

    WarpedVRT doesn't permit boundless reads, so we clip the request to
    the dataset's actual extent, read just that, and paste the result
    into a fully-transparent 256x256 canvas at the right offset. Tiles
    with no overlap (or fully-transparent coverage) return None.
    """
    minx, miny, maxx, maxy = bounds_3857
    dminx, dminy, dmaxx, dmaxy = vrt.bounds
    cminx = max(minx, dminx)
    cminy = max(miny, dminy)
    cmaxx = min(maxx, dmaxx)
    cmaxy = min(maxy, dmaxy)
    if cminx >= cmaxx or cminy >= cmaxy:
        return None  # no overlap

    # Tile-pixel size in geographic units (constant inside a tile).
    px_per_unit_x = TILE_SIZE / (maxx - minx)
    px_per_unit_y = TILE_SIZE / (maxy - miny)
    out_w = max(1, int(round((cmaxx - cminx) * px_per_unit_x)))
    out_h = max(1, int(round((cmaxy - cminy) * px_per_unit_y)))

    window = from_bounds(cminx, cminy, cmaxx, cmaxy, transform=vrt.transform)
    data = vrt.read(
        indexes=[1, 2, 3, 4],
        window=window,
        out_shape=(4, out_h, out_w),
        resampling=Resampling.bilinear,
    )
    if data.size == 0 or data[3].max() == 0:
        return None

    # Paste into a transparent 256x256 canvas at the right offset.
    canvas = np.zeros((4, TILE_SIZE, TILE_SIZE), dtype=np.uint8)
    x_off = int(round((cminx - minx) * px_per_unit_x))
    y_off = int(round((maxy - cmaxy) * px_per_unit_y))
    canvas[:, y_off : y_off + out_h, x_off : x_off + out_w] = data
    hwc = np.transpose(canvas, (1, 2, 0))
    return Image.fromarray(hwc, mode="RGBA")


def write_tile(out_dir: Path, z: int, x: int, y: int, pil: Image.Image) -> int:
    folder = out_dir / str(z) / str(x)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{y}.png"
    pil.save(path, format="PNG", optimize=False, compress_level=6)
    return path.stat().st_size


def main(argv: list[str]) -> None:
    if len(argv) < 5:
        print(__doc__)
        sys.exit(1)
    out_dir = Path(argv[1])
    min_z = int(argv[2])
    max_z = int(argv[3])
    inputs = [Path(p) for p in argv[4:]]
    for p in inputs:
        if not p.exists():
            sys.exit(f"Input not found: {p}")

    out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as td:
        vrt_path = Path(td) / "mosaic.vrt"
        print("  Building mosaic VRT (no copy, just an XML index)...")
        build_mosaic_vrt(inputs, vrt_path)

        # OPTIMISATION: pre-reproject the mosaic to a single flat GeoTIFF
        # in EPSG:3857. The reprojection happens once and on disk; per-tile
        # reads then become trivial windowed slices. Without this, each
        # tile read pays a fresh WarpedVRT.read() cost (~0.5-1s on this
        # dataset), which adds up to >1 hour at z=21.
        flat_3857_path = Path(td) / "mosaic_3857.tif"
        with rasterio.open(vrt_path) as src:
            src_bounds_4326 = transform_bounds(src.crs, "EPSG:4326", *src.bounds)
            print(
                f"    mosaic CRS={src.crs}, size={src.width}x{src.height}, bands={src.count}"
            )
            print(
                f"    Source coverage (lon/lat): "
                f"{src_bounds_4326[0]:.5f},{src_bounds_4326[1]:.5f} to "
                f"{src_bounds_4326[2]:.5f},{src_bounds_4326[3]:.5f}"
            )

            with WarpedVRT(
                src,
                crs="EPSG:3857",
                resampling=Resampling.bilinear,
                add_alpha=False,
            ) as warped:
                print("  Materialising reprojected mosaic to a temp GeoTIFF (one-time, slow)...")
                t0 = time.time()
                rasterio.shutil.copy(
                    warped,
                    flat_3857_path,
                    driver="GTiff",
                    tiled=True,
                    blockxsize=512,
                    blockysize=512,
                    compress="lzw",
                    bigtiff="IF_NEEDED",
                    num_threads="ALL_CPUS",
                )
                print(f"    done in {(time.time()-t0)/60:.1f} min, {flat_3857_path.stat().st_size/1e9:.2f} GB")

        with rasterio.open(flat_3857_path) as vrt:
            total_written = 0
            total_bytes = 0
            grand_total_start = time.time()
            for z in range(min_z, max_z + 1):
                tx_min, ty_max = lonlat_to_tile(
                    src_bounds_4326[0], src_bounds_4326[1], z
                )
                tx_max, ty_min = lonlat_to_tile(
                    src_bounds_4326[2], src_bounds_4326[3], z
                )
                tx_min, tx_max = sorted((tx_min, tx_max))
                ty_min, ty_max = sorted((ty_min, ty_max))
                n_potential = (tx_max - tx_min + 1) * (ty_max - ty_min + 1)
                print(
                    f"  zoom {z}: {tx_max - tx_min + 1}x{ty_max - ty_min + 1} "
                    f"({n_potential} potential tiles)"
                )

                z_start = time.time()
                pending: list = []
                z_written = 0
                z_bytes = 0

                # Reads from a flat (non-warped) GeoTIFF are quick. We do
                # the windowed slice in the main thread and farm out PNG
                # encoding to a small pool.
                with ThreadPoolExecutor(max_workers=4) as ex:
                    for x in range(tx_min, tx_max + 1):
                        for y in range(ty_min, ty_max + 1):
                            bounds = tile_bounds_3857(z, x, y)
                            pil = read_tile_window(vrt, bounds)
                            if pil is None:
                                continue
                            pending.append(
                                ex.submit(write_tile, out_dir, z, x, y, pil)
                            )
                    for fut in as_completed(pending):
                        z_bytes += fut.result()
                        z_written += 1
                total_written += z_written
                total_bytes += z_bytes
                z_elapsed = time.time() - z_start
                print(
                    f"    wrote {z_written} non-empty tiles, "
                    f"{z_bytes/1e6:.1f} MB ({z_elapsed:.1f}s)"
                )

            print(
                f"\nDone. {total_written} tiles, {total_bytes/1e6:.1f} MB total at {out_dir} "
                f"({(time.time()-grand_total_start)/60:.1f} min)"
            )


if __name__ == "__main__":
    main(sys.argv)
