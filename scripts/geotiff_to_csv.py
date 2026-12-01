# /// script
# requires-python = ">=3.10"
# dependencies = ["rasterio==1.4.4", "numpy>=1.24"]
# ///

"""Convert a local GeoTIFF elevation band to a Silltrace CSV matrix."""

import argparse
import csv
import io
from pathlib import Path

import numpy as np
import rasterio


def read_elevations(path, band):
    with rasterio.open(path, driver="GTiff") as raster:
        if band not in raster.indexes:
            raise ValueError(f"Choose a band from 1 through {raster.count}.")
        if max(raster.shape) > 1000 or raster.width * raster.height > 250_000:
            raise ValueError("Crop the raster to at most 1,000 pixels per axis and 250,000 cells.")
        if raster.dtypes[band - 1].startswith("complex"):
            raise ValueError("The elevation band must contain real-valued samples.")
        raw = raster.read(band, masked=True)
        scale = raster.scales[band - 1]
        offset = raster.offsets[band - 1]

    if not np.isfinite([scale, offset]).all():
        raise ValueError("The elevation band has a nonfinite scale or offset.")
    valid = ~np.ma.getmaskarray(raw) & np.isfinite(raw.data)
    if not valid.any():
        raise ValueError("The elevation band has no finite valid cells.")
    with np.errstate(over="ignore", invalid="ignore"):
        values = raw.data.astype(np.float64, copy=False) * scale + offset
    valid_values = values[valid]
    if not np.isfinite(valid_values).all() or np.abs(valid_values).max() > 1e9:
        raise ValueError("Silltrace requires valid elevations between -1e9 and 1e9 after scaling.")
    return values, valid


def to_csv(values, valid, decimals):
    output = io.StringIO(newline="")
    rows = csv.writer(output, lineterminator="\n")
    spec = "" if decimals is None else f".{decimals}f"
    for row, mask in zip(values, valid):
        rows.writerow(format(float(value), spec) if keep else "NA" for value, keep in zip(row, mask))
    return output.getvalue().encode("ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Local GeoTIFF")
    parser.add_argument("output", type=Path, help="New CSV file")
    parser.add_argument("--band", type=int, default=1, help="Elevation band, counted from 1")
    parser.add_argument("--decimals", type=int, help="Round to this many decimal places (0 through 17)")
    args = parser.parse_args()
    if args.decimals is not None and not 0 <= args.decimals <= 17:
        parser.error("--decimals must be between 0 and 17.")
    if not args.input.is_file():
        parser.error("Select an existing local GeoTIFF.")

    try:
        values, valid = read_elevations(args.input, args.band)
        payload = to_csv(values, valid, args.decimals)
        with args.output.open("xb") as output:
            output.write(payload)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    height, width = values.shape
    print(f"Wrote {width} by {height} elevation cells ({len(payload):,} CSV bytes).")


if __name__ == "__main__":
    main()
