# /// script
# requires-python = ">=3.10"
# dependencies = ["fiona==1.10.1"]
# ///

"""Exercise the inspection map handoff with local CSV and GeoTIFF files."""

import csv
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import fiona


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "map_inspection.py"
ASSETS = "assets.csv"
DISPATCH = "dispatch.csv"
COVERAGE = "coverage.csv"
OUTPUT = "inspection.gpkg"
ASSET_HEADER = " Asset ID , Easting_ftUS , NORTHING_FTUS , inspection_date,work_order,station_ft,gate_key,access_road\n"
ASSET_ONE = '00001,"3,623,763.25","507,371.5",2027-01-02,000007,"1,250",007,"Café, ""North"""\n'
ASSET_TWO = "00002,3623765,507369,1/3/2027,000008,1252,009,South Gate\n"
DISPATCH_HEADER = " Asset ID , FIRST connection LEVEL \n"
COVERAGE_HEADER = " Asset_ID , Reason \n"
PARAMETERS = ("--levels", "0.9,1.05", "--elevation-unit", "US survey ft", "--vertical-datum", "NAVD88")


class MapInspectionTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="silltrace-map-test-")
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.output = self.directory / OUTPUT
        self.write(ASSETS, ASSET_HEADER + ASSET_ONE + "\n" + ASSET_TWO)
        self.write(DISPATCH, DISPATCH_HEADER + "00001,1.025\n")
        self.write(COVERAGE, COVERAGE_HEADER + "00002,Missing elevation\n")

    def write(self, name, data):
        (self.directory / name).write_bytes(data.encode("utf-8-sig"))

    def invoke(self, args):
        return subprocess.run(
            args, cwd=self.directory, capture_output=True, encoding="utf-8",
            env={**os.environ, "LC_ALL": "C", "PROJ_NETWORK": "OFF"},
        )

    def make_map(self, assets=ASSETS, dispatch=DISPATCH, coverage=COVERAGE, *options, crs="EPSG:3452",
                 parameters=PARAMETERS):
        return self.invoke([
            sys.executable, str(SCRIPT), str(assets), dispatch, coverage, OUTPUT,
            "--crs", crs, *parameters, *options,
        ])

    def assert_success(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_keeps_coordinates_text_keys_and_run_parameters(self):
        result = self.make_map(ASSETS, DISPATCH, COVERAGE, "--dem", "levee.tif", "--neighbors", "8",
                               "--source-xy", "3623773,507375", "--source-xy", "3623775,507373")
        self.assert_success(result)
        self.assertRegex(result.stdout, r"^1 dispatch points? and 1 coverage review points?\. Wrote inspection\.gpkg\.\n$")
        self.assertCountEqual(fiona.listlayers(self.output), ["dispatch", "coverage_review"])

        with fiona.open(self.output, layer="dispatch") as layer:
            self.assertEqual(layer.crs.to_epsg(), 3452)
            self.assertEqual(layer.schema["geometry"], "Point")
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (3623763.25, 507371.5))
            self.assertEqual(dict(point.properties), {
                "Asset ID": "00001", "Easting_ftUS": "3,623,763.25", "NORTHING_FTUS": "507,371.5",
                "inspection_date": "2027-01-02", "work_order": "000007", "station_ft": "1,250",
                "gate_key": "007", "access_road": 'Café, "North"', "First connection level": 1.025,
            })
        with fiona.open(self.output, layer="coverage_review") as layer:
            self.assertEqual(layer.crs.to_epsg(), 3452)
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (3623765, 507369))
            self.assertEqual(point.properties["Asset ID"], "00002")
            self.assertEqual(point.properties["work_order"], "000008")
            self.assertEqual(point.properties["inspection_date"], "1/3/2027")
            self.assertEqual(point.properties["Coverage reason"], "Missing elevation")

        with closing(sqlite3.connect(self.output)) as database:
            descriptions = dict(database.execute("SELECT table_name, description FROM gpkg_contents"))
            self.assertEqual(set(descriptions), {"dispatch", "coverage_review"})
            run_details = descriptions["dispatch"]
            for value in ("0.9", "1.05", "US survey ft", "NAVD88", "EPSG:3452", "levee.tif", "8",
                          ASSETS, DISPATCH, COVERAGE, "3623773,507375", "3623775,507373"):
                self.assertIn(value, run_details)
            version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
            self.assertIn(f"Silltrace version: {version}", run_details)
            self.assertNotIn("NAVD88", descriptions["coverage_review"] or "")
            self.assertEqual(database.execute("SELECT typeof(\"Asset ID\"), typeof(\"First connection level\") "
                                              "FROM dispatch").fetchone(), ("text", "real"))

    def test_keeps_empty_layers_and_rejects_overwriting(self):
        self.write(DISPATCH, DISPATCH_HEADER)
        self.write(COVERAGE, COVERAGE_HEADER)
        result = self.make_map()
        self.assert_success(result)
        self.assertIn("0 dispatch points and 0 coverage review points.", result.stdout)
        for name, field in (("dispatch", "First connection level"), ("coverage_review", "Coverage reason")):
            with fiona.open(self.output, layer=name) as layer:
                self.assertEqual(len(layer), 0)
                self.assertEqual(layer.crs.to_epsg(), 3452)
                self.assertIn(field, layer.schema["properties"])
        original = self.output.read_bytes()
        result = self.make_map()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(OUTPUT, result.stderr)
        self.assertRegex(result.stderr, r"(?i)exist|new path")
        self.assertEqual(self.output.read_bytes(), original)

    def test_uses_metre_crs_and_preserves_original_work_order(self):
        self.write(ASSETS, "asset_id,easting_m,northing_m,work_order,fid,geom,First connection level\n"
                   "00001,608451,5442099,+0017,000004,Gate position,Old estimate\n")
        self.write(DISPATCH, "Asset ID,Work order,First connection level\n00001,'+0017,1.025\n")
        self.write(COVERAGE, COVERAGE_HEADER)
        self.assert_success(self.make_map(crs="EPSG:26910"))

        with fiona.open(self.output, layer="dispatch") as layer:
            self.assertEqual(layer.crs.to_epsg(), 26910)
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (608451, 5442099))
            self.assertEqual(point.properties["work_order"], "+0017")
            self.assertEqual(point.properties["fid"], "000004")
            self.assertEqual(point.properties["geom"], "Gate position")
            self.assertEqual(point.properties["First connection level"], "Old estimate")
            self.assertEqual(point.properties["First connection level_"], 1.025)

    def test_rejects_incompatible_coordinate_units(self):
        result = self.make_map(crs="EPSG:26910")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("assets.csv: line 1", result.stderr)
        self.assertIn("easting_m", result.stderr)
        self.assertFalse(self.output.exists())

        result = self.make_map(crs="EPSG:4326")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--crs", result.stderr)
        self.assertIn("projected", result.stderr)
        self.assertFalse(self.output.exists())

    def test_maps_inventory_with_empty_trailing_spreadsheet_columns(self):
        self.write(ASSETS, 'Asset ID,Easting (m),Northing (m),Inspection Date,Work Order,Access Road,, \r\n'
                   '00001,"500,009","5,449,995",10/12/2026,001241,"North gate, east side",,\r\n'
                   '00002,500011,5449995,,001263,Service Lane,,\r\n')
        self.assert_success(self.make_map(crs="EPSG:26910"))

        with fiona.open(self.output, layer="dispatch") as layer:
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (500009, 5449995))
            self.assertEqual(dict(point.properties), {
                "Asset ID": "00001", "Easting (m)": "500,009", "Northing (m)": "5,449,995",
                "Inspection Date": "10/12/2026", "Work Order": "001241", "Access Road": "North gate, east side",
                "First connection level": 1.025,
            })

    def test_names_populated_trailing_inventory_column_in_error(self):
        self.write(ASSETS, ASSET_HEADER.rstrip("\n") + ",\r\n"
                   + ASSET_ONE.rstrip("\n") + ",Field annotation\r\n")
        result = self.make_map()
        self.assertEqual(result.returncode, 2)
        self.assertIn("assets.csv: line 2, column 9", result.stderr)
        self.assertIn("give this column a header or clear its values", result.stderr)
        self.assertFalse(self.output.exists())

    def test_invalid_csv_reports_location_and_leaves_no_map(self):
        cases = [
            (ASSETS, ASSET_HEADER + ASSET_ONE + ASSET_ONE, 3, 1, r"duplicate|twice"),
            (ASSETS, ASSET_HEADER + ASSET_ONE.replace('"3,623,763.25"', '"36,23,763.25"'), 2, 2, r"number|decimal"),
            (ASSETS, ASSET_HEADER + ASSET_ONE + "\n00002,3623765\n", 4, 3, r"missing|field"),
            (ASSETS, ASSET_HEADER + ASSET_ONE.replace('"3,623,763.25"', '"3,623,763.25'), 2, 2, r"double quotes"),
            (DISPATCH, DISPATCH_HEADER + "00999,1.025\n", 2, 1, r"asset|inventory"),
            (DISPATCH, DISPATCH_HEADER + "00001,1.025\n00001,1.026\n", 3, 1, r"duplicate|twice"),
            (DISPATCH, DISPATCH_HEADER + "00001,NaN\n", 2, 2, r"number|decimal|finite"),
            (DISPATCH, "Asset ID,First connection level,Work order\n00001,1.025,000017\n", 2, 3, r"work order"),
            (COVERAGE, COVERAGE_HEADER + "00002,\n", 2, 2, r"coverage reason"),
            (COVERAGE, COVERAGE_HEADER + "00001,Missing elevation\n", 2, 1, r"dispatch|both"),
        ]
        for filename, data, row, column, fix in cases:
            with self.subTest(filename=filename, data=data):
                original = (self.directory / filename).read_bytes()
                self.write(filename, data)
                try:
                    result = self.make_map()
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    self.assertIn(f"{filename}: line {row}, column {column}", result.stderr)
                    self.assertRegex(result.stderr.lower(), fix)
                    self.assertFalse(self.output.exists())
                finally:
                    (self.directory / filename).write_bytes(original)

    def test_maps_both_reports_from_the_original_port_gdal_export(self):
        assets = ROOT / "examples" / "port-electrical-export.csv"
        dispatch, coverage = "port-dispatch.csv", "port-coverage.csv"
        parameters = ("--levels", "1203,1204", "--elevation-unit", "m", "--vertical-datum", "Example datum")
        for output, extra in ((dispatch, []), (coverage, ["--coverage-review"])):
            result = self.invoke([
                "node", str(ROOT / "bin" / "silltrace.mjs"), str(ROOT / "examples" / "drainage-basin.tif"),
                "--source-xy", "608451,5442099", "--assets", str(assets),
                *parameters, "--dispatch", *extra, "--report", output,
            ])
            self.assert_success(result)

        result = self.make_map(assets, dispatch, coverage, crs="EPSG:26910", parameters=parameters)
        self.assert_success(result)
        self.assertEqual(result.stdout, "1 dispatch point and 2 coverage review points. Wrote inspection.gpkg.\n")
        with fiona.open(self.output, layer="dispatch") as layer:
            self.assertEqual(layer.crs.to_epsg(), 26910)
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (608459, 5442093))
            self.assertEqual(point.properties["asset_id"], "00121")
            self.assertEqual(point.properties["work_order"], "00731")
            self.assertEqual(point.properties["First connection level"], 1204)
        with fiona.open(self.output, layer="coverage_review") as layer:
            reasons = {point.properties["asset_id"]: point.properties["Coverage reason"] for point in layer}
            self.assertEqual(reasons, {"00122": "Missing elevation", "00123": "Outside the DEM"})

    def test_maps_one_gdal_row_with_bom_crlf_and_exact_zero(self):
        access_road = "Caf\u00e9, east"
        self.write(ASSETS, "Y,asset_id,X,work_order,access_road\r\n"
                   f'5442093,00001,-0e-999,00731,"{access_road}"\r\n')
        self.write(DISPATCH, "Asset ID,Work order,First connection level\r\n00001,00731,1.025\r\n")
        self.write(COVERAGE, COVERAGE_HEADER)

        self.assert_success(self.make_map(crs="EPSG:26910"))
        with fiona.open(self.output, layer="dispatch") as layer:
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (0, 5442093))
            self.assertEqual(point.properties["asset_id"], "00001")
            self.assertEqual(point.properties["work_order"], "00731")
            self.assertEqual(point.properties["access_road"], access_road)

    def test_maps_exact_coordinate_headers_before_gdal_aliases(self):
        self.write(ASSETS, 'X,Y,asset_id,Easting (m),Northing (m)\r\n9,10,00001,"608,459",5442093\r\n')
        self.write(COVERAGE, COVERAGE_HEADER)

        self.assert_success(self.make_map(crs="EPSG:26910"))
        with fiona.open(self.output, layer="dispatch") as layer:
            [point] = layer
            self.assertEqual(point.geometry.coordinates, (608459, 5442093))
            self.assertEqual((point.properties["X"], point.properties["Y"]), ("9", "10"))

    def test_rejects_incomplete_or_invalid_gdal_coordinates_before_writing(self):
        gdal_header = "X,Y,asset_id\r\n"
        cases = [
            ("blank exact", "X,Y,asset_id,easting_m,northing_m\r\n608459,5442093,00001,,5442093\r\n",
             "line 2, column 4 (easting_m): use a finite number"),
            ("incomplete exact", "X,Y,asset_id,easting_m\r\n608459,5442093,00001,608461\r\n",
             "line 1, column 5: add the missing northing_m"),
            ("wrong unit", "X,Y,asset_id,easting_ftUS,northing_ftUS\r\n608459,5442093,00001,8,9\r\n",
             "line 1, column 6: add the missing easting_m"),
            ("partial pair", "X,asset_id\r\n608459,00001\r\n", "line 1, column 3: add the missing easting_m"),
            ("competing alias", "X,Y,POINT_X,asset_id\r\n608459,5442093,9,00001\r\n",
             "line 1, column 5: add the missing easting_m"),
            ("blank alias", gdal_header + "608459,,00001\r\n", "line 2, column 2 (Y): use a finite number"),
            ("digit grouping", gdal_header + '"608,459",5442093,00001\r\n',
             "line 2, column 1 (X): use a finite number"),
            ("decimal comma", gdal_header + '608459,"5442093,5",00001\r\n',
             "line 2, column 2 (Y): use a finite number"),
            ("nonbreaking space", gdal_header + "608\u202f459,5442093,00001\r\n",
             "line 2, column 1 (X): use a finite number"),
            ("underflow", gdal_header + "-1e-999,5442093,00001\r\n",
             "line 2, column 1 (X): the number is too small to represent"),
        ]
        self.write(COVERAGE, COVERAGE_HEADER)
        for name, data, message in cases:
            with self.subTest(name=name):
                self.write(ASSETS, data)
                result = self.make_map(crs="EPSG:26910")
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn(f"{ASSETS}: {message}", result.stderr)
                self.assertFalse(self.output.exists())

    def test_maps_both_reports_from_the_monthly_screening(self):
        assets = ROOT / "examples" / "luling-jan-inspection.csv"
        dispatch, coverage = "jan-dispatch.csv", "jan-coverage.csv"
        for output, extra in ((dispatch, []), (coverage, ["--coverage-review"])):
            result = self.invoke([
                "node", str(ROOT / "bin" / "silltrace.mjs"), str(ROOT / "examples" / "luling.tif"),
                "--source-xy", "3623773,507375", "--assets", str(assets), *PARAMETERS,
                "--dispatch", *extra, "--report", output,
            ])
            self.assert_success(result)

        result = self.make_map(assets, dispatch, coverage)
        self.assert_success(result)
        self.assertEqual(result.stdout, "48 dispatch points and 8 coverage review points. Wrote inspection.gpkg.\n")

        with assets.open(encoding="utf-8-sig", newline="") as stream:
            inventory = {row["asset_id"]: row for row in csv.DictReader(stream) if row["asset_id"]}
        ids = {}
        for layer_name, expected_count in (("dispatch", 48), ("coverage_review", 8)):
            with fiona.open(self.output, layer=layer_name) as layer:
                self.assertEqual(len(layer), expected_count)
                ids[layer_name] = set()
                for point in layer:
                    asset_id = point.properties["asset_id"]
                    ids[layer_name].add(asset_id)
                    original = inventory[asset_id]
                    for name, value in original.items():
                        self.assertEqual(point.properties[name], value)
        self.assertIn("00005", ids["dispatch"])
        self.assertTrue(ids["dispatch"].isdisjoint(ids["coverage_review"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
