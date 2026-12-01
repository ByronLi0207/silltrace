# /// script
# requires-python = ">=3.9"
# dependencies = ["Pillow==11.3.0"]
# ///

"""Convert the public-domain Sherman Island 3DEP snapshot to elevation CSV."""

import argparse
import csv
import io
import math
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
WIDTH = 200
HEIGHT = 120
MAX_TIFF_BYTES = 2 * 1024 * 1024
SERVICE = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
PARAMETERS = {
    "bbox": "-121.795,38.043,-121.772,38.054",
    "bboxSR": "4326",
    "imageSR": "3857",
    "size": f"{WIDTH},{HEIGHT}",
    "format": "tiff",
    "pixelType": "F32",
    "interpolation": "RSP_NearestNeighbor",
    "renderingRule": '{"rasterFunction":"None"}',
    "f": "image",
}


def to_csv(payload):
    with Image.open(io.BytesIO(payload)) as image:
        if (image.format, image.mode, image.size) != ("TIFF", "F", (WIDTH, HEIGHT)):
            raise ValueError("Expected a 200 by 120 single-band floating-point TIFF")
        nodata_tag = image.tag_v2.get(42113)
        nodata = float(nodata_tag) if nodata_tag is not None else None
        pixels = list(image.getdata())

    output = io.StringIO(newline="")
    rows = csv.writer(output, lineterminator="\n")
    for offset in range(0, len(pixels), WIDTH):
        rows.writerow(
            f"{pixel:.3f}" if math.isfinite(pixel) and pixel != nodata else "NA"
            for pixel in pixels[offset : offset + WIDTH]
        )
    return output.getvalue().encode("ascii")


def write_atomically(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        name = Path(temporary.name)
        try:
            temporary.write(payload)
            temporary.close()
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".cache" / "sherman-island.tif")
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "sherman-island.csv")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--from-tiff", type=Path, help="Convert an existing TIFF without network access")
    source.add_argument("--refresh", action="store_true", help="Download a fresh TIFF instead of using the cache")
    args = parser.parse_args()

    needs_download = args.from_tiff is None and (args.refresh or not args.cache.is_file())
    if needs_download:
        with urlopen(f"{SERVICE}?{urlencode(PARAMETERS)}", timeout=30) as response:
            payload = response.read(MAX_TIFF_BYTES + 1)
    else:
        with (args.from_tiff or args.cache).open("rb") as cached:
            payload = cached.read(MAX_TIFF_BYTES + 1)
    if len(payload) > MAX_TIFF_BYTES:
        raise ValueError("TIFF exceeds the 2 MiB download limit")

    result = to_csv(payload)
    if needs_download:
        write_atomically(args.cache, payload)
    write_atomically(args.output, result)
    print(f"Wrote {WIDTH} by {HEIGHT} elevation cells ({len(result):,} CSV bytes).")


if __name__ == "__main__":
    main()
