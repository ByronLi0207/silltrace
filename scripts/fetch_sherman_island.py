# /// script
# requires-python = ">=3.9"
# dependencies = ["Pillow==11.3.0"]
# ///

"""Replay the pinned Sherman Island 3DEP snapshot or request a fresh crop."""

import argparse
import csv
import io
import math
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
PINNED_TIFF = ROOT / "data" / "source" / "sherman-island-3dep.tif"
SOURCE_SHA256 = "b72541e52b17e0c67b2aea3c64c96ab4a44d5f2e53efbebc284517f4d777c64a"
REPLAY_SHA256 = "cdaa12bed20a86263a69c4ccefa97580b7614cf5cabe298e3b0b58c13c216f1d"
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
    parser.add_argument("--cache", type=Path, help="Save the downloaded TIFF to this path in refresh mode")
    parser.add_argument("--output", type=Path, help="Write the converted CSV to this path")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--from-tiff", type=Path, help="Convert an existing TIFF without network access")
    source.add_argument("--refresh", action="store_true", help="Download a new crop into separate files")
    args = parser.parse_args()

    if args.cache and not args.refresh:
        parser.error("--cache applies only with --refresh.")
    if args.refresh:
        tiff_path = args.cache or ROOT / ".cache" / "sherman-island-fresh.tif"
        output_path = args.output or ROOT / ".cache" / "sherman-island-fresh.csv"
    else:
        tiff_path = args.from_tiff or PINNED_TIFF
        stem = "replay" if tiff_path.resolve() == PINNED_TIFF.resolve() else "local"
        output_path = args.output or ROOT / ".artifacts" / f"sherman-island-{stem}.csv"

    pinned_path = PINNED_TIFF.resolve()
    if output_path.resolve() in {pinned_path, tiff_path.resolve()}:
        parser.error("Choose a CSV output path distinct from both TIFF paths.")
    if args.refresh and tiff_path.resolve() == pinned_path:
        parser.error("Choose a separate destination for the freshly downloaded TIFF.")

    try:
        if args.refresh:
            with urlopen(f"{SERVICE}?{urlencode(PARAMETERS)}", timeout=30) as response:
                payload = response.read(MAX_TIFF_BYTES + 1)
        else:
            with tiff_path.open("rb") as original:
                payload = original.read(MAX_TIFF_BYTES + 1)
        if len(payload) > MAX_TIFF_BYTES:
            raise ValueError("TIFF exceeds the 2 MiB size limit.")

        replay = not args.refresh and tiff_path.resolve() == pinned_path
        if replay and sha256(payload).hexdigest() != SOURCE_SHA256:
            raise ValueError("The bundled TIFF SHA-256 does not match the recorded source.")
        result = to_csv(payload)
        if replay and sha256(result).hexdigest() != REPLAY_SHA256:
            raise ValueError("The replayed CSV SHA-256 does not match the recorded snapshot.")
        if args.refresh:
            write_atomically(tiff_path, payload)
        write_atomically(output_path, result)
    except (OSError, ValueError) as error:
        parser.error(str(error))

    if replay:
        print("Verified the pinned TIFF and replayed CSV SHA-256 checksums.")
    print(f"Wrote {WIDTH} by {HEIGHT} elevation cells ({len(result):,} CSV bytes).")


if __name__ == "__main__":
    main()
