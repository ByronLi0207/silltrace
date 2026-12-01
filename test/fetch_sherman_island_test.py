"""Exercise output handling without making any USGS requests."""

from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
import importlib.util
import io
from os import link
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[1]
ARTIFACTS = REPO / ".artifacts"
OLD_TIFF = b"previous TIFF"
OLD_CSV = b"previous CSV"
NEW_TIFF = b"downloaded TIFF"
NEW_CSV = b"converted CSV"


class RefreshOutputs(unittest.TestCase):
    def setUp(self):
        ARTIFACTS.mkdir(exist_ok=True)
        scratch = TemporaryDirectory(dir=ARTIFACTS, prefix="refresh-test-")
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        script = self.root / "scripts" / "fetch_sherman_island.py"
        script.parent.mkdir()
        shutil.copyfile(REPO / "scripts" / script.name, script)
        spec = importlib.util.spec_from_file_location("isolated_fetch", script)
        self.fetch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.fetch)
        self.pinned = {
            self.fetch.PINNED_TIFF: b"bundled TIFF",
            self.root / "data" / "sherman-island.csv": b"bundled CSV",
            self.root / "data" / "sherman-island.grid.json": b"bundled sidecar",
        }
        for path, contents in self.pinned.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)
        self.tiff = self.root / "downloads" / "fresh.tif"
        self.csv = self.root / "results" / "fresh.csv"
        self.tiff.parent.mkdir()
        self.csv.parent.mkdir()

    def refresh(self, *, tiff=None, csv=None, succeeds=True, fetches=True):
        arguments = ["fetch", "--refresh", "--cache", str(tiff or self.tiff),
                     "--output", str(csv or self.csv)]
        stderr = io.StringIO()
        with patch.object(sys, "argv", arguments), redirect_stdout(io.StringIO()), redirect_stderr(stderr):
            with patch.object(self.fetch, "urlopen", return_value=io.BytesIO(NEW_TIFF)) as request:
                with patch.object(self.fetch, "to_csv", return_value=NEW_CSV):
                    if succeeds:
                        self.fetch.main()
                    else:
                        with self.assertRaises(SystemExit) as stopped:
                            self.fetch.main()
                        self.assertEqual(stopped.exception.code, 2)
                self.assertEqual(request.call_count, int(fetches), stderr.getvalue())
        return stderr.getvalue()

    def assert_previous_outputs(self):
        self.assertEqual(self.tiff.read_bytes(), OLD_TIFF)
        self.assertEqual(self.csv.read_bytes(), OLD_CSV)
        self.assertEqual(list(self.tiff.parent.iterdir()), [self.tiff])
        self.assertEqual(list(self.csv.parent.iterdir()), [self.csv])

    def test_either_refresh_output_rejects_all_bundled_paths_before_fetching(self):
        for path in self.pinned:
            for destination in ("tiff", "csv"):
                with self.subTest(path=path.name, destination=destination):
                    self.refresh(**{destination: path}, succeeds=False, fetches=False)
        for path, contents in self.pinned.items():
            self.assertEqual(path.read_bytes(), contents)

    def assert_offline_destination_rejected(self, destination, source):
        arguments = ["fetch", "--output", str(destination)]
        if source is not None:
            arguments.extend(("--from-tiff", str(source)))
        stderr = io.StringIO()
        source_sha = sha256(self.pinned[self.fetch.PINNED_TIFF]).hexdigest()
        replay_sha = sha256(NEW_CSV).hexdigest()
        with patch.object(sys, "argv", arguments), redirect_stdout(io.StringIO()), redirect_stderr(stderr):
            with patch.object(self.fetch, "SOURCE_SHA256", source_sha), patch.object(self.fetch, "REPLAY_SHA256", replay_sha):
                with patch.object(self.fetch, "urlopen") as request, patch.object(self.fetch, "to_csv", return_value=NEW_CSV) as convert:
                    with self.assertRaises(SystemExit) as stopped:
                        self.fetch.main()
                    self.assertEqual(stopped.exception.code, 2)
        request.assert_not_called()
        convert.assert_not_called()
        self.assertIn("protected file", stderr.getvalue())
        for path, contents in self.pinned.items():
            self.assertEqual(path.read_bytes(), contents)

    def test_offline_modes_reject_bundled_destinations(self):
        self.tiff.write_bytes(NEW_TIFF)
        for source in (None, self.tiff):
            for path, contents in self.pinned.items():
                with self.subTest(source=source, destination=path.name):
                    try:
                        self.assert_offline_destination_rejected(path, source)
                    finally:
                        if path.read_bytes() != contents:
                            path.write_bytes(contents)

    def test_offline_modes_reject_aliases_of_bundled_csv_and_sidecar(self):
        self.tiff.write_bytes(NEW_TIFF)
        for source in (None, self.tiff):
            for path, contents in self.pinned.items():
                if path == self.fetch.PINNED_TIFF:
                    continue
                for alias in ("symlink", "hardlink"):
                    with self.subTest(source=source, destination=path.name, alias=alias):
                        if alias == "symlink":
                            self.csv.symlink_to(path)
                        else:
                            link(path, self.csv)
                        try:
                            self.assert_offline_destination_rejected(self.csv, source)
                        finally:
                            self.csv.unlink()
                            if path.read_bytes() != contents:
                                path.write_bytes(contents)

    def test_refresh_rejects_symlink_and_hardlink_aliases(self):
        protected = self.root / "data" / "sherman-island.csv"
        self.csv.symlink_to(protected)
        self.refresh(succeeds=False, fetches=False)
        self.csv.unlink()
        link(protected, self.tiff)
        self.refresh(succeeds=False, fetches=False)
        self.tiff.unlink()
        self.tiff.write_bytes(OLD_TIFF)
        link(self.tiff, self.csv)
        self.refresh(succeeds=False, fetches=False)

    def test_fresh_outputs_must_be_distinct_files(self):
        self.refresh(csv=self.csv.parent / ".." / "downloads" / "fresh.tif", succeeds=False, fetches=False)
        self.refresh(csv=self.tiff / "fresh.csv", succeeds=False, fetches=False)

    def test_refresh_with_an_active_destination_lock_does_not_fetch(self):
        with self.fetch.lock_outputs((self.csv,)):
            result = self.refresh(succeeds=False, fetches=False)
            self.assertIn("Output locked", result)
        self.assertEqual(list(self.tiff.parent.iterdir()), [])
        self.assertEqual(list(self.csv.parent.iterdir()), [])

    def test_a_second_staging_failure_leaves_previous_outputs_intact(self):
        self.tiff.write_bytes(OLD_TIFF)
        self.csv.write_bytes(OLD_CSV)
        create_file = self.fetch.NamedTemporaryFile

        def fail_csv_staging(*args, **kwargs):
            if kwargs.get("dir") == self.csv.parent:
                raise OSError("injected staging failure")
            return create_file(*args, **kwargs)

        with patch.object(self.fetch, "NamedTemporaryFile", side_effect=fail_csv_staging):
            self.assertIn("injected staging failure", self.refresh(succeeds=False))
        self.assert_previous_outputs()

    def test_a_second_install_failure_rolls_back_the_previous_pair(self):
        self.tiff.write_bytes(OLD_TIFF)
        self.csv.write_bytes(OLD_CSV)
        self.fail_csv_install()
        self.assert_previous_outputs()

    def test_a_second_install_failure_removes_a_new_tiff(self):
        self.fail_csv_install()
        self.assertEqual(list(self.tiff.parent.iterdir()), [])
        self.assertEqual(list(self.csv.parent.iterdir()), [])

    def test_a_first_install_failure_leaves_previous_outputs_intact(self):
        self.tiff.write_bytes(OLD_TIFF)
        self.csv.write_bytes(OLD_CSV)
        with patch.object(Path, "replace", side_effect=OSError("injected first install failure")):
            self.assertIn("injected first install failure", self.refresh(succeeds=False))
        self.assert_previous_outputs()

    def fail_csv_install(self):
        replace_file = Path.replace

        def fail_on_csv(path, destination):
            if destination == self.csv:
                raise OSError("injected install failure")
            return replace_file(path, destination)

        with patch.object(Path, "replace", fail_on_csv):
            self.assertIn("injected install failure", self.refresh(succeeds=False))

    def test_successfully_refreshes_a_pair_again(self):
        self.refresh()
        self.assertEqual(self.tiff.read_bytes(), NEW_TIFF)
        self.assertEqual(self.csv.read_bytes(), NEW_CSV)
        self.tiff.write_bytes(OLD_TIFF)
        self.csv.write_bytes(OLD_CSV)
        self.refresh()
        self.assertEqual(self.tiff.read_bytes(), NEW_TIFF)
        self.assertEqual(self.csv.read_bytes(), NEW_CSV)
        self.assertEqual(list(self.tiff.parent.iterdir()), [self.tiff])
        self.assertEqual(list(self.csv.parent.iterdir()), [self.csv])


if __name__ == "__main__":
    unittest.main()
