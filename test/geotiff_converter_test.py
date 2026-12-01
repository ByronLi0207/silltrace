# /// script
# requires-python = ">=3.10"
# dependencies = ["rasterio==1.4.4", "numpy>=1.24"]
# ///

"""Exercise the optional GeoTIFF converter with non-affine metadata."""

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

    def convert(self, source, output, *options):
        return subprocess.run(
            [sys.executable, str(CONVERTER), str(source), str(output), *options, "--decimals", "0"],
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
