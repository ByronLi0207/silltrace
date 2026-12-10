# /// script
# requires-python = ">=3.10"
# dependencies = ["rasterio==1.4.4", "numpy>=1.24"]
# ///

"""Exercise GeoTIFF conversion and affine sidecars."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

import numpy as np
import rasterio
from rasterio.control import GroundControlPoint
from rasterio.crs import CRS
from rasterio.errors import NotGeoreferencedWarning
from rasterio.transform import Affine


ROOT = Path(__file__).resolve().parents[1]
CONVERTER = ROOT / "scripts" / "geotiff_to_csv.py"
EXPECTED_CSV = b"0,1\n2,3\n"


def rpc_tags():
    tags = {}
    for axis in ("LINE", "SAMP", "LAT", "LONG", "HEIGHT"):
        tags[f"{axis}_OFF"] = "0"
        tags[f"{axis}_SCALE"] = "1"
    for axis in ("LINE", "SAMP"):
        tags[f"{axis}_NUM_COEFF"] = "0 1" + " 0" * 18
        tags[f"{axis}_DEN_COEFF"] = "1" + " 0" * 19
    return tags


class GeoTiffConverterTest(unittest.TestCase):
    def setUp(self):
        artifacts = ROOT / ".artifacts"
        artifacts.mkdir(exist_ok=True)
        scratch = tempfile.TemporaryDirectory(prefix="geotiff-test-", dir=artifacts)
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)

    def convert(self, source, output, *options, decimals=0):
        args = [sys.executable, str(CONVERTER), str(source), str(output), *options]
        if decimals is not None:
            args.extend(("--decimals", str(decimals)))
        return subprocess.run(
            args,
            cwd=ROOT,
            capture_output=True,
            text=True,
        )

    def assert_non_affine_rejected(self, use_gcps):
        source = self.directory / "source.tif"
        csv = self.directory / "terrain.csv"
        metadata = self.directory / "terrain.grid.json"
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", NotGeoreferencedWarning)
            with rasterio.open(source, "w", driver="GTiff", width=2, height=2, count=1, dtype="float32") as raster:
                raster.write(np.array([[0, 1], [2, 3]], dtype="float32"), 1)
                if use_gcps:
                    raster.gcps = (
                        [
                            GroundControlPoint(row=0, col=0, x=-123, y=48),
                            GroundControlPoint(row=0, col=1, x=-122, y=48),
                            GroundControlPoint(row=1, col=0, x=-123, y=47),
                        ],
                        CRS.from_epsg(4326),
                    )
                else:
                    raster.update_tags(ns="RPC", **rpc_tags())
            with rasterio.open(source) as raster:
                if use_gcps:
                    self.assertEqual(raster.gcps[1], CRS.from_epsg(4326))
                    self.assertEqual(len(raster.gcps[0]), 3)
                else:
                    self.assertIsNotNone(raster.rpcs)

        sidecar_result = self.convert(source, csv, "--metadata", str(metadata))
        self.assertNotEqual(sidecar_result.returncode, 0, sidecar_result.stdout + sidecar_result.stderr)
        self.assertIn("affine", sidecar_result.stderr)
        self.assertIn("GCP" if use_gcps else "RPC", sidecar_result.stderr)
        self.assertFalse(csv.exists())
        self.assertFalse(metadata.exists())

        csv_result = self.convert(source, csv)
        self.assertEqual(csv_result.returncode, 0, csv_result.stdout + csv_result.stderr)
        self.assertEqual(csv.read_bytes(), EXPECTED_CSV)

    def test_rejects_ground_control_points_for_spatial_metadata(self):
        self.assert_non_affine_rejected(use_gcps=True)

    def test_rejects_rpc_for_spatial_metadata(self):
        self.assert_non_affine_rejected(use_gcps=False)

    def test_scales_wide_integers_before_rounding_to_binary64(self):
        source = self.directory / "wide.tif"
        csv = self.directory / "wide.csv"
        start = 2**53
        with rasterio.open(
            source, "w", driver="GTiff", width=3, height=1, count=1,
            dtype="uint64", crs="EPSG:26910", transform=Affine(2, 0, 608450, 0, -2, 5442100),
        ) as raster:
            raster.write(np.array([[start, start + 1, start + 2]], dtype="uint64"), 1)
            raster.scales = (1,)
            raster.offsets = (-start,)

        result = self.convert(source, csv, decimals=None)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(csv.read_bytes(), b"0.0,1.0,2.0\n")

        with rasterio.open(source, "r+") as raster:
            raster.offsets = (1_000_000_000 - start,)
        invalid_csv = self.directory / "outside.csv"
        result = self.convert(source, invalid_csv, decimals=None)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"{source}: band 1, row 1, column 2", result.stderr)
        self.assertIn("Correct the band's scale or offset", result.stderr)
        self.assertFalse(invalid_csv.exists())

    def test_affine_sidecar_matches_rotated_scaled_and_masked_csv(self):
        source = self.directory / "rotated.tif"
        csv = self.directory / "terrain.csv"
        metadata = self.directory / "terrain.grid.json"
        crs = CRS.from_epsg(32610)
        transform = Affine(20, 30, 505000, 15, -40, 5375000)
        with rasterio.open(
            source, "w", driver="GTiff", width=3, height=2, count=1,
            dtype="int16", nodata=-9999, crs=crs, transform=transform,
        ) as raster:
            raster.write(np.array([[4, -9999, -4], [0, 2, 10]], dtype="int16"), 1)
            raster.scales = (0.25,)
            raster.offsets = (12.5,)
            raster.set_band_unit(1, "m")

        result = self.convert(source, csv, "--metadata", str(metadata), decimals=2)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        csv_bytes = csv.read_bytes()
        self.assertEqual(csv_bytes, b"13.50,NA,11.50\n12.50,13.00,15.00\n")
        sidecar = json.loads(metadata.read_text(encoding="ascii"))
        self.assertEqual(sidecar["schema"], "silltrace-grid-v1")
        self.assertEqual((sidecar["width"], sidecar["height"]), (3, 2))
        self.assertEqual(sidecar["crs"]["code"], "EPSG:32610")
        self.assertEqual(CRS.from_wkt(sidecar["crs"]["wkt"]), crs)
        self.assertEqual(sidecar["transform"], [505000, 20, 30, 5375000, 15, -40])
        self.assertEqual(sidecar["elevationUnit"], "m")
        self.assertIsNone(sidecar["verticalDatum"])
        self.assertEqual(sidecar["csvSha256"], hashlib.sha256(csv_bytes).hexdigest())


if __name__ == "__main__":
    unittest.main(verbosity=2)
