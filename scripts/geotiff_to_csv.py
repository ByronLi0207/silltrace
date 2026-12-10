# /// script
# requires-python = ">=3.10"
# dependencies = ["rasterio==1.4.4", "numpy>=1.24"]
# ///

"""Convert a local GeoTIFF elevation band to a Silltrace CSV matrix."""

import argparse
import csv
import hashlib
import io
import json
from fractions import Fraction
from pathlib import Path

import numpy as np
import rasterio


def read_elevations(raster, band):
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

    if raw.dtype.kind in "iu" and raw.dtype.itemsize == 8:
        samples = raw.data[valid]
        if max(abs(int(samples.min())), abs(int(samples.max()))) > 2**53:
            exact_scale = Fraction(scale)
            exact_offset = Fraction(offset)
            values = np.zeros(raw.shape, dtype=np.float64)
            for row, column in zip(*np.nonzero(valid)):
                elevation = int(raw.data[row, column]) * exact_scale + exact_offset
                if abs(elevation) > 1_000_000_000:
                    raise ValueError(
                        f"{raster.name}: band {band}, row {row + 1}, column {column + 1}: "
                        "Scaled elevation must be between -1e9 and 1e9. Correct the band's scale or offset."
                    )
                values[row, column] = float(elevation)
            return values, valid

    with np.errstate(over="ignore", invalid="ignore"):
        values = raw.data.astype(np.float64, copy=False) * scale + offset
    valid_values = values[valid]
    if not np.isfinite(valid_values).all() or np.abs(valid_values).max() > 1e9:
        raise ValueError("Silltrace requires valid elevations between -1e9 and 1e9 after scaling.")
    return values, valid


def coordinate_references(crs):
    if crs is None:
        return None, None, None
    try:
        definition = crs.to_dict(projjson=True)
    except rasterio.errors.CRSError:
        definition = {}
    components = definition.get("components", [definition])
    vertical = next((item for item in components if item.get("type") == "VerticalCRS"), {})
    datum = vertical.get("datum") or vertical.get("datum_ensemble") or {}
    axes = vertical.get("coordinate_system", {}).get("axis", [])
    vertical_unit = axes[0].get("unit") if axes else None
    if isinstance(vertical_unit, dict):
        vertical_unit = vertical_unit.get("name")
    if vertical:
        horizontal = next((item for item in components if item is not vertical), None)
        crs = rasterio.crs.CRS.from_dict(horizontal) if horizontal else None
    if crs is None:
        return None, datum.get("name"), vertical_unit
    authority = crs.to_authority(confidence_threshold=100)
    return {
        "code": ":".join(authority) if authority else None,
        "wkt": crs.to_wkt(version="WKT2_2019"),
    }, datum.get("name"), vertical_unit


def metadata_text(value, limit, label):
    if value is None:
        return None
    value = value.strip()
    if not value or len(value) > limit:
        raise ValueError(f"{label} must contain 1 to {limit} characters.")
    return value


def spatial_metadata(raster, band, payload, unit_override, datum_override):
    if raster.gcps[0] or raster.tags(ns="RPC"):
        raise ValueError(
            "GIS metadata supports affine georeferencing. Warp GCP or RPC imagery to an affine "
            "GeoTIFF before using --metadata, or omit --metadata for elevation values only."
        )
    crs, vertical_datum, vertical_unit = coordinate_references(raster.crs)
    unit = unit_override if unit_override is not None else raster.units[band - 1] or vertical_unit
    datum = datum_override if datum_override is not None else vertical_datum
    affine = raster.transform
    transform = None if affine.is_identity and raster.crs is None else affine.to_gdal()
    if transform is not None and (affine.is_degenerate or not np.isfinite(transform).all()):
        raise ValueError("Expected a non-singular affine transform with finite coefficients.")
    if crs is not None:
        crs["code"] = metadata_text(crs["code"], 128, "CRS code")
        crs["wkt"] = metadata_text(crs["wkt"], 32_768, "CRS WKT")
    return {
        "schema": "silltrace-grid-v1",
        "width": raster.width,
        "height": raster.height,
        "crs": crs,
        "transform": transform,
        "elevationUnit": metadata_text(unit, 48, "Elevation unit"),
        "verticalDatum": metadata_text(datum, 512, "Vertical datum"),
        "csvSha256": hashlib.sha256(payload).hexdigest(),
    }


def to_csv(values, valid, decimals):
    output = io.StringIO(newline="")
    rows = csv.writer(output, lineterminator="\n")
    spec = "" if decimals is None else f".{decimals}f"
    for row, mask in zip(values, valid):
        rows.writerow(format(float(value), spec) if keep else "NA" for value, keep in zip(row, mask))
    return output.getvalue().encode("ascii")


def write_outputs(outputs):
    created = []
    try:
        for path, payload in outputs:
            with path.open("xb") as output:
                created.append(path)
                output.write(payload)
    except OSError:
        for path in reversed(created):
            path.unlink(missing_ok=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Local GeoTIFF")
    parser.add_argument("output", type=Path, help="New CSV file")
    parser.add_argument("--band", type=int, default=1, help="Elevation band, counted from 1")
    parser.add_argument("--decimals", type=int, help="Round to this many decimal places (0 through 17)")
    parser.add_argument("--metadata", type=Path, help="Write GIS metadata to a new JSON sidecar")
    parser.add_argument("--elevation-unit", help="Known elevation band unit for the sidecar")
    parser.add_argument("--vertical-datum", help="Known vertical datum for the sidecar")
    args = parser.parse_args()
    if args.decimals is not None and not 0 <= args.decimals <= 17:
        parser.error("--decimals must be between 0 and 17.")
    if not args.input.is_file():
        parser.error("Select an existing local GeoTIFF.")
    if args.metadata is None and (args.elevation_unit is not None or args.vertical_datum is not None):
        parser.error("Elevation unit and vertical datum overrides require --metadata.")

    try:
        with rasterio.open(args.input, driver="GTiff") as raster:
            values, valid = read_elevations(raster, args.band)
            payload = to_csv(values, valid, args.decimals)
            outputs = [(args.output, payload)]
            if args.metadata is not None:
                sidecar = spatial_metadata(raster, args.band, payload, args.elevation_unit, args.vertical_datum)
                json_bytes = (json.dumps(sidecar, indent=2, allow_nan=False) + "\n").encode("ascii")
                outputs.append((args.metadata, json_bytes))
        write_outputs(outputs)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    height, width = values.shape
    print(f"Wrote {width} by {height} elevation cells ({len(payload):,} CSV bytes).")
    if args.metadata is not None:
        print("Wrote GIS metadata and the elevation CSV checksum.")


if __name__ == "__main__":
    main()
