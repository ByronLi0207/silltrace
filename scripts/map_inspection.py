# /// script
# requires-python = ">=3.10"
# dependencies = ["fiona==1.10.1"]
# ///

"""Join local Silltrace reports to the original inspection points."""

import argparse
import json
import math
import os
import re
import tempfile
from pathlib import Path

import fiona
from fiona.crs import CRS


CSV_FIELD = re.compile(r'(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",\r\n]*))(,|\r\n|\n|\r|$)')
NEWLINE = re.compile(r"\r\n|\r|\n")
DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
THOUSANDS = re.compile(r"[+-]?[1-9][0-9]{0,2}(?:,[0-9]{3})+(?:\.[0-9]+)?")
FORMULA = re.compile(r"^\s*[=+@\-＝＋＠－]")


def csv_location(path, line, column):
    return f"{path}: line {line}, column {column}"


def csv_records(path):
    try:
        with path.open(encoding="utf-8-sig", newline="") as source:
            text = source.read()
    except UnicodeError as error:
        raise ValueError(f"{path}: save the CSV as UTF-8 and try again.") from error
    offset = 0
    line = row_line = 1
    fields = []
    while True:
        match = CSV_FIELD.match(text, offset)
        location = csv_location(path, line, len(fields) + 1)
        if not match:
            raise ValueError(f"{location}: use double quotes around fields with commas or line breaks. "
                             "Double any quotes inside a quoted field.")
        quoted, plain, separator = match.groups()
        field = plain if quoted is None else quoted.replace('""', '"')
        if "\x00" in field:
            raise ValueError(f"{location}: remove the null character from this field.")
        fields.append(field)
        offset = match.end()
        if quoted is not None:
            line += len(NEWLINE.findall(quoted))
        if separator == ",":
            continue
        if len(fields) > 1 or field.strip():
            yield row_line, fields
        if not separator:
            return
        line += 1
        row_line = line
        fields = []


def name_key(header):
    return re.sub(r"[()\s_]+", "_", header.strip().lower()).strip("_")


def read_table(path, required, *, coordinate_headers=()):
    records = csv_records(path)
    line, headers = next(records, (1, []))
    headers = [header.strip() for header in headers]
    width = len(headers)
    if coordinate_headers:
        while headers and not headers[-1]:
            headers.pop()
    columns = {}
    for index, header in enumerate(headers):
        key = name_key(header)
        if not key or key in columns:
            location = csv_location(path, line, index + 1)
            raise ValueError(f"{location}: give this field a nonempty, unique header.")
        columns[key] = index
    if coordinate_headers and "x" in columns and "y" in columns:
        has_other_axes = any(key in {"easting", "northing", "point_x", "point_y"}
                             or key.startswith(("easting_", "northing_")) for key in columns)
        if not has_other_axes:
            columns.update(zip(map(name_key, coordinate_headers), (columns["x"], columns["y"])))
    for header in (*required, *coordinate_headers):
        if name_key(header) not in columns:
            location = csv_location(path, line, len(headers) + 1)
            raise ValueError(f"{location}: add the missing {header} column to the header.")

    rows = {}
    id_column = columns["asset_id"]
    for line, fields in records:
        if len(fields) != width:
            location = csv_location(path, line, min(len(fields), width) + 1)
            raise ValueError(f"{location}: give one field per header. Quote values with commas.")
        for index in range(len(headers), width):
            if fields[index].strip():
                location = csv_location(path, line, index + 1)
                raise ValueError(f"{location}: give this column a header or clear its values.")
        del fields[len(headers):]
        asset_id = fields[id_column]
        if not asset_id.strip() or asset_id in rows:
            location = csv_location(path, line, id_column + 1)
            problem = "duplicate asset ID" if asset_id in rows else "empty asset ID"
            raise ValueError(f"{location} ({headers[id_column]}): {problem}. Enter a unique asset ID.")
        rows[asset_id] = (line, fields)
    return headers, columns, rows


def number(field, location, unit="", *, allow_grouping=True):
    value = field.strip()
    if allow_grouping and THOUSANDS.fullmatch(value):
        value = value.replace(",", "")
    parsed = float(value) if DECIMAL.fullmatch(value) else math.nan
    if not math.isfinite(parsed):
        hint = ' Quote values with thousands separators, as in "1,250.5".' if allow_grouping else ''
        raise ValueError(f"{location}: use a finite number{unit} with a decimal point.{hint}")
    if parsed == 0 and re.search(r"[1-9]", re.split(r"[eE]", value, maxsplit=1)[0]):
        raise ValueError(f"{location}: the number is too small to represent.")
    return parsed


def map_crs(label):
    match = re.fullmatch(r"EPSG:([0-9]+)", label.strip(), re.IGNORECASE)
    if not match:
        raise ValueError("--crs: give the DEM EPSG code, as in EPSG:3452.")
    try:
        crs = CRS.from_epsg(int(match[1]))
        factor = crs.linear_units_factor[1] if crs.is_projected else 0
    except (ValueError, fiona.errors.CRSError) as error:
        raise ValueError("--crs: give a valid projected EPSG code from the DEM.") from error
    if math.isclose(factor, 1):
        return crs, "m", "metres"
    if math.isclose(factor, 1200 / 3937):
        return crs, "ftUS", "US survey ft"
    raise ValueError("--crs: use the DEM's projected EPSG code in metres or US survey feet.")


def inventory(path, suffix, unit):
    coordinate_headers = (f"easting_{suffix}", f"northing_{suffix}")
    headers, columns, rows = read_table(path, ("asset_id",), coordinate_headers=coordinate_headers)
    axes = [columns[name_key(header)] for header in coordinate_headers]
    allow_grouping = name_key(headers[axes[0]]) != "x"
    points = {}
    for asset_id, (line, fields) in rows.items():
        xy = tuple(number(fields[index],
                          f"{csv_location(path, line, index + 1)} ({headers[index]})", f" in {unit}",
                          allow_grouping=allow_grouping)
                   for index in axes)
        points[asset_id] = {
            "geometry": {"type": "Point", "coordinates": xy},
            "properties": dict(zip(headers, fields)),
        }
    if not points:
        raise ValueError(f"{path}: add at least one asset below the header.")
    work_order = columns.get("work_order")
    return headers, points, None if work_order is None else headers[work_order]


def available_name(name, used):
    while name.casefold() in used:
        name += "_"
    used.add(name.casefold())
    return name


def join_report(path, points, work_order, used_ids, field, label, numeric=False):
    _, columns, rows = read_table(path, ("Asset ID", field))
    field_column = columns[name_key(field)]
    order_column = columns.get("work_order")
    features = []
    for asset_id, (line, fields) in rows.items():
        id_location = csv_location(path, line, columns["asset_id"] + 1)
        if asset_id not in points:
            raise ValueError(f"{id_location} (Asset ID): {asset_id!r} is missing from the original asset CSV. "
                             "Use the original asset CSV and regenerate both reports.")
        if asset_id in used_ids:
            raise ValueError(f"{id_location} (Asset ID): {asset_id!r} also appears in {used_ids[asset_id]}. "
                             "Use dispatch and coverage CSVs from the same run.")
        point = points[asset_id]
        if work_order is not None and order_column is not None:
            original_order = point["properties"][work_order]
            saved_order = "'" + original_order if FORMULA.match(original_order) else original_order
            if fields[order_column] != saved_order:
                location = csv_location(path, line, order_column + 1)
                raise ValueError(f"{location} (Work order): work order for {asset_id!r} differs from the "
                                 "original asset CSV. Regenerate both reports from that CSV.")
        location = f"{csv_location(path, line, field_column + 1)} ({field})"
        value = fields[field_column]
        if numeric:
            value = number(value, location)
        elif not value.strip():
            raise ValueError(f"{location}: enter a coverage reason or regenerate the coverage CSV.")
        features.append({**point, "properties": {**point["properties"], label: value}})
        used_ids[asset_id] = path
    return features


def run_description(args, crs, unit):
    levels = args.levels.split(",")
    if len(levels) != 2:
        raise ValueError("--levels: give two water levels separated by a comma, as in 0.9,1.05.")
    baseline, target = (number(level, "--levels") for level in levels)
    if baseline >= target:
        raise ValueError("--levels: put the lower baseline water level first.")
    metadata = {
        "Coordinate system": crs.to_string(),
        "Horizontal unit": unit,
        "Baseline water level": levels[0].strip(),
        "Target water level": levels[1].strip(),
        "Elevation unit": args.elevation_unit,
        "Vertical datum": args.vertical_datum,
        "Asset file": args.assets.name,
        "Dispatch file": args.dispatch.name,
        "Coverage file": args.coverage.name,
    }
    if args.dem:
        metadata["DEM"] = args.dem.name
    if args.source_xy:
        for source in args.source_xy:
            pair = source.split(",")
            if len(pair) != 2:
                raise ValueError("--source-xy: give easting,northing in the DEM CRS.")
            for coordinate in pair:
                number(coordinate, "--source-xy", f" in {unit}")
        metadata["Source coordinates"] = " / ".join(args.source_xy)
    if args.neighbors:
        metadata["Neighbors"] = args.neighbors
    package = Path(__file__).resolve().parents[1] / "package.json"
    metadata["Silltrace version"] = json.loads(package.read_text(encoding="utf-8"))["version"]
    return "\n".join(f"{label}: {value}" for label, value in metadata.items())


def write_map(args, crs, description, headers, layers):
    output = args.output
    if output.suffix.lower() != ".gpkg":
        raise ValueError(f"{output}: choose a new path ending in .gpkg.")
    if os.path.lexists(output):
        raise ValueError(f"{output}: the file already exists. Choose a new .gpkg path.")

    used = {header.casefold() for header in headers} | {label.casefold() for _, label, _, _ in layers}
    fid = available_name("fid", used)
    geometry = available_name("geom", used)
    properties = dict.fromkeys(headers, "str")
    with tempfile.TemporaryDirectory(prefix=".silltrace-", dir=output.parent) as directory:
        path = Path(directory) / output.name
        for layer, label, kind, features in layers:
            schema = {"geometry": "Point", "properties": {**properties, label: kind}}
            layer_description = description if layer == "dispatch" else "Assets with no DEM assessment."
            with fiona.open(path, "w", driver="GPKG", layer=layer, crs=crs, schema=schema,
                            FID=fid, GEOMETRY_NAME=geometry, DESCRIPTION=layer_description) as target:
                target.writerecords(features)
        # Publish both closed layers together, without replacing an existing file.
        try:
            os.link(path, output)
        except FileExistsError as error:
            raise ValueError(f"{output}: the file already exists. Choose a new .gpkg path.") from error
        except OSError as error:
            raise ValueError(f"{output}: cannot publish the GeoPackage. Choose a writable local folder "
                             f"that supports hard links. {error.strerror}") from error


def label(value):
    value = value.strip()
    if not value or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise argparse.ArgumentTypeError("give nonempty text on one line.")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path, help="original asset point CSV")
    parser.add_argument("dispatch", type=Path, help="CSV from --dispatch")
    parser.add_argument("coverage", type=Path, help="CSV from --dispatch --coverage-review")
    parser.add_argument("output", type=Path, help="new .gpkg file")
    parser.add_argument("--crs", required=True, help="projected EPSG code of the DEM and point coordinates")
    parser.add_argument("--levels", required=True, help="baseline,target water levels of the screening run")
    parser.add_argument("--elevation-unit", type=label, required=True)
    parser.add_argument("--vertical-datum", type=label, required=True)
    parser.add_argument("--dem", type=Path, help="DEM filename to record")
    parser.add_argument("--source-xy", action="append", help="inlet easting,northing to record, repeatable")
    parser.add_argument("--neighbors", choices=("4", "8"), help="neighbor rule to record")
    args = parser.parse_args()
    try:
        crs, suffix, unit = map_crs(args.crs)
        description = run_description(args, crs, unit)
        headers, points, work_order = inventory(args.assets, suffix, unit)
        used = {header.casefold() for header in headers}
        threshold = available_name("First connection level", used)
        reason = available_name("Coverage reason", used)
        used_ids = {}
        dispatch = join_report(args.dispatch, points, work_order, used_ids,
                               "First connection level", threshold, numeric=True)
        coverage = join_report(args.coverage, points, work_order, used_ids, "reason", reason)
        write_map(args, crs, description, headers,
                  [("dispatch", threshold, "float", dispatch), ("coverage_review", reason, "str", coverage)])
    except (ValueError, OSError, fiona.errors.FionaError) as error:
        parser.exit(2, f"{parser.prog}: {error}\n")
    dispatch_points = "point" if len(dispatch) == 1 else "points"
    coverage_points = "point" if len(coverage) == 1 else "points"
    print(f"{len(dispatch)} dispatch {dispatch_points} and {len(coverage)} coverage review {coverage_points}. "
          f"Wrote {args.output}.")


if __name__ == "__main__":
    main()
