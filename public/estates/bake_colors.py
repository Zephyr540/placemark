"""
Bake the coffee-portal block palette + default planting attributes into
a KMZ so they're permanent inside the KML itself.

KML colour format is AABBGGRR (alpha, blue, green, red), each byte hex.

Each placemark also gets an `ExtendedData` block carrying:
    variety         — "Arabica" by default
    youngAcres      — "0" by default
    oldAcres        — "" (filled in by the coffee-portal once it knows
                       the geometry area; left empty here so we don't
                       lie about acreage)

Run with:
    python bake_colors.py sannajignekhan/blocks.kmz

The KMZ is overwritten in place. This is idempotent — re-running on an
already-baked file re-applies the same colours and re-validates the
ExtendedData (existing values are preserved, only missing keys are
added with defaults).
"""

import os
import sys
import shutil
import zipfile
import tempfile
import xml.etree.ElementTree as ET

# Block -> #RRGGBB. Mirrors BLOCK_PALETTE in
# app/components/estate_selector.tsx. Keep these two lists in sync until we
# remove the runtime override (we're about to do that).
BLOCK_COLOURS = {
    "A Block":            "#e41a1c",
    "B Block":            "#377eb8",
    "D Block":            "#4daf4a",
    "E Block":            "#984ea3",
    "C Block":            "#ff7f00",
    "DJK Block":          "#ffff33",
    "No 82 (Jungle)":     "#a65628",
    "Tea Block (Jungle)": "#f781bf",
    "F Block":            "#66c2a5",
    "G Block":            "#fc8d62",
    "No 86":              "#8da0cb",
    "No 78":              "#e78ac3",
    "No 77":              "#a6d854",
    "No 87":              "#ffd92f",
    "TTK Block":          "#e5c494",
    "Govt Block":         "#1b9e77",
    "L Block":            "#d95f02",
    "No 79 Block":        "#7570b3",
    "No 3 Block":         "#e7298a",
}

FILL_ALPHA = 0x40   # ≈ 0.25 opacity, matches BLOCK_FILL_OPACITY in the app
LINE_ALPHA = 0xff   # fully opaque outline (clean boundary on satellite)
LINE_WIDTH = 2

# Default planting attributes written into each Placemark's ExtendedData
# when the key isn't already present. The coffee-portal's Blocks tab
# overwrites these per-block once the user edits them.
DEFAULT_ATTRS = {
    "variety":    "Arabica",
    "youngAcres": "0",
    # oldAcres intentionally absent — the coffee-portal computes the
    # polygon's geodesic area on import and uses that as oldAcres when
    # the value isn't pinned. Hardcoding here would just lie.
}

KML_NS = "http://www.opengis.net/kml/2.2"
ET.register_namespace("", KML_NS)


def rgb_to_kml(rgb_hex: str, alpha: int) -> str:
    h = rgb_hex.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"{alpha:02x}{b}{g}{r}".lower()


def q(tag: str) -> str:
    """Namespace-qualify a KML tag for ElementTree."""
    return f"{{{KML_NS}}}{tag}"


def find_or_create(parent: ET.Element, tag: str) -> ET.Element:
    el = parent.find(q(tag))
    if el is None:
        el = ET.SubElement(parent, q(tag))
    return el


def ensure_extended_data(pm: ET.Element, defaults: dict) -> None:
    """Add missing keys to a Placemark's <ExtendedData>. Existing values
    are preserved so we don't trample anything the user typed."""
    ext = pm.find(q("ExtendedData"))
    if ext is None:
        ext = ET.SubElement(pm, q("ExtendedData"))
    present = {
        (d.get("name") or "").strip(): d for d in ext.findall(q("Data"))
    }
    for key, default_val in defaults.items():
        if key in present:
            continue
        d = ET.SubElement(ext, q("Data"), name=key)
        ET.SubElement(d, q("value")).text = default_val


def apply_style_to_placemark(pm: ET.Element, fill_kml: str, line_kml: str) -> None:
    # Drop any existing Style / styleUrl so our colour wins decisively.
    for old in list(pm.findall(q("Style"))) + list(pm.findall(q("styleUrl"))):
        pm.remove(old)

    # Insert a fresh inline Style block. Order inside Placemark doesn't
    # matter for KML readers, but we put Style after <name> for tidiness.
    style = ET.Element(q("Style"))

    poly = ET.SubElement(style, q("PolyStyle"))
    ET.SubElement(poly, q("color")).text = fill_kml
    ET.SubElement(poly, q("fill")).text = "1"
    ET.SubElement(poly, q("outline")).text = "1"

    line = ET.SubElement(style, q("LineStyle"))
    ET.SubElement(line, q("color")).text = line_kml
    ET.SubElement(line, q("width")).text = str(LINE_WIDTH)

    # Place the Style element right after <name> if present, else first.
    insert_after = pm.find(q("name"))
    if insert_after is not None:
        idx = list(pm).index(insert_after) + 1
        pm.insert(idx, style)
    else:
        pm.insert(0, style)


def bake_kml_bytes(kml_bytes: bytes) -> bytes:
    root = ET.fromstring(kml_bytes)

    touched = 0
    skipped = []
    for pm in root.iter(q("Placemark")):
        name_el = pm.find(q("name"))
        name = (name_el.text or "").strip() if name_el is not None else ""
        if not name or name not in BLOCK_COLOURS:
            skipped.append(name or "(unnamed)")
            continue
        fill_kml = rgb_to_kml(BLOCK_COLOURS[name], FILL_ALPHA)
        line_kml = rgb_to_kml(BLOCK_COLOURS[name], LINE_ALPHA)
        apply_style_to_placemark(pm, fill_kml, line_kml)
        ensure_extended_data(pm, DEFAULT_ATTRS)
        touched += 1

    print(f"  Coloured {touched} placemarks.")
    if skipped:
        print(f"  Skipped (no entry in palette): {skipped}")

    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def main(kmz_path: str) -> None:
    if not os.path.isfile(kmz_path):
        sys.exit(f"Not a file: {kmz_path}")

    with tempfile.TemporaryDirectory() as td:
        with zipfile.ZipFile(kmz_path, "r") as z:
            z.extractall(td)

        # Find the .kml file inside (typically doc.kml).
        kml_file = None
        for root, _, files in os.walk(td):
            for f in files:
                if f.lower().endswith(".kml"):
                    kml_file = os.path.join(root, f)
                    break
            if kml_file:
                break
        if not kml_file:
            sys.exit("No .kml found inside the KMZ.")
        print(f"  Editing {os.path.relpath(kml_file, td)}")

        with open(kml_file, "rb") as fp:
            kml_bytes = fp.read()
        new_kml = bake_kml_bytes(kml_bytes)
        with open(kml_file, "wb") as fp:
            fp.write(new_kml)

        # Rezip everything in the temp dir back into the kmz.
        tmp_out = kmz_path + ".new"
        with zipfile.ZipFile(tmp_out, "w", zipfile.ZIP_DEFLATED) as z:
            for root, _, files in os.walk(td):
                for f in files:
                    full = os.path.join(root, f)
                    arc = os.path.relpath(full, td).replace(os.sep, "/")
                    z.write(full, arc)
        shutil.move(tmp_out, kmz_path)
        print(f"  Wrote {kmz_path}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python bake_colors.py <file.kmz> [<file2.kmz> ...]")
        sys.exit(1)
    for path in sys.argv[1:]:
        print(f"Baking colours into {path} ...")
        main(path)
