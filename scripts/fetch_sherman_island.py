# /// script
# requires-python = ">=3.9"
# dependencies = ["Pillow==11.3.0"]
# ///

"""Replay the pinned Sherman Island 3DEP snapshot or request a fresh crop."""

import argparse
import csv
import io
import math
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from pathlib import Path
from shutil import copy2
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
PINNED_TIFF = ROOT / "data" / "source" / "sherman-island-3dep.tif"
BUNDLED_CSV = ROOT / "data" / "sherman-island.csv"
BUNDLED_SIDECAR = ROOT / "data" / "sherman-island.grid.json"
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
    from PIL import Image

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


def same_destination(first, second):
    return first == second or (first.exists() and second.exists() and first.samefile(second))


def validate_outputs(paths, protected):
    destinations = []
    for path in paths:
        destination = path.resolve()
        for source in protected:
            if same_destination(destination, source):
                raise ValueError(f"Choose an output path distinct from the protected file {source.name}.")
        if destination.exists() and not destination.is_file():
            raise ValueError(f"Output must be a regular file: {destination}")
        if any(
            same_destination(destination, other) or destination in other.parents or other in destination.parents
            for other in destinations
        ):
            raise ValueError("Choose separate files for the fresh TIFF and CSV.")
        destinations.append(destination)
    return destinations


@contextmanager
def lock_outputs(paths):
    lock_paths = [path.with_name(f".{path.name}.silltrace-lock") for path in sorted(paths)]
    if any(lock == destination or lock in destination.parents for lock in lock_paths for destination in paths):
        raise ValueError("An output path collides with a refresh lock directory.")
    held = []
    try:
        for lock in lock_paths:
            lock.parent.mkdir(parents=True, exist_ok=True)
            try:
                lock.mkdir()
            except FileExistsError as error:
                raise ValueError(f"Output locked. Check for another active conversion: {lock}") from error
            held.append(lock)
        yield
    finally:
        for lock in reversed(held):
            lock.rmdir()


def stage_file(path, payload):
    temporary = NamedTemporaryFile(dir=path.parent, delete=False)
    staged = Path(temporary.name)
    try:
        with temporary:
            temporary.write(payload)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    return staged


def write_atomically(path, payload):
    staged = stage_file(path, payload)
    try:
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def install_pair(tiff_path, payload, csv_path, result):
    # Stage both replacements before altering either destination. Only the
    # first replacement needs a backup because a failed second rename leaves
    # its destination untouched.
    with ExitStack() as cleanup:
        staged_tiff = stage_file(tiff_path, payload)
        cleanup.callback(staged_tiff.unlink, missing_ok=True)
        staged_csv = stage_file(csv_path, result)
        cleanup.callback(staged_csv.unlink, missing_ok=True)
        backup = None
        preserve_backup = False
        try:
            if tiff_path.exists():
                backup = stage_file(tiff_path, b"")
                copy2(tiff_path, backup)
            staged_tiff.replace(tiff_path)
            try:
                staged_csv.replace(csv_path)
            except BaseException:
                try:
                    if backup is None:
                        tiff_path.unlink()
                    else:
                        backup.replace(tiff_path)
                except OSError as error:
                    preserve_backup = True
                    recovery = f" Previous TIFF saved at {backup}." if backup is not None else ""
                    raise OSError(f"Fresh CSV install failed and TIFF rollback failed.{recovery}") from error
                raise
        finally:
            if backup is not None and not preserve_backup:
                backup.unlink(missing_ok=True)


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

    try:
        pinned_path = PINNED_TIFF.resolve()
        tiff_path = tiff_path.resolve()
        if args.refresh:
            tiff_path, output_path = validate_outputs(
                (tiff_path, output_path),
                (pinned_path, BUNDLED_CSV.resolve(), BUNDLED_SIDECAR.resolve()),
            )
            destinations = (tiff_path, output_path)
        else:
            (output_path,) = validate_outputs((output_path,), (pinned_path, tiff_path))
            destinations = (output_path,)

        with lock_outputs(destinations):
            if args.refresh:
                with urlopen(f"{SERVICE}?{urlencode(PARAMETERS)}", timeout=30) as response:
                    payload = response.read(MAX_TIFF_BYTES + 1)
            else:
                with tiff_path.open("rb") as original:
                    payload = original.read(MAX_TIFF_BYTES + 1)
            if len(payload) > MAX_TIFF_BYTES:
                raise ValueError("TIFF exceeds the 2 MiB size limit.")

            replay = not args.refresh and tiff_path == pinned_path
            if replay and sha256(payload).hexdigest() != SOURCE_SHA256:
                raise ValueError("The bundled TIFF SHA-256 does not match the recorded source.")
            result = to_csv(payload)
            if replay and sha256(result).hexdigest() != REPLAY_SHA256:
                raise ValueError("The replayed CSV SHA-256 does not match the recorded snapshot.")
            if args.refresh:
                install_pair(tiff_path, payload, output_path, result)
            else:
                write_atomically(output_path, result)
    except (OSError, ValueError) as error:
        parser.error(str(error))

    if replay:
        print("Verified the pinned TIFF and replayed CSV SHA-256 checksums.")
    print(f"Wrote {WIDTH} by {HEIGHT} elevation cells ({len(result):,} CSV bytes).")


if __name__ == "__main__":
    main()
