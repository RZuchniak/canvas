import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from restore import safe_relative, validate_backup


class RecoveryValidation(unittest.TestCase):
    def fixture(self, directory, member="./board.json", link=False):
        checksums = {}
        volumes = {}
        for key in ("database", "assets"):
            name = key + ".tar.gz"
            path = directory / name
            with tarfile.open(path, "w:gz") as archive:
                info = tarfile.TarInfo(member)
                info.size = 2
                if link:
                    info.type = tarfile.SYMTYPE
                    info.linkname = "/etc/passwd"
                    info.size = 0
                archive.addfile(info, io.BytesIO(b"{}"))
            checksums[name] = hashlib.sha256(path.read_bytes()).hexdigest()
            volumes[key] = name
        (directory / "manifest.json").write_text(json.dumps({"format": 1, "complete": True, "volumes": volumes, "checksums": checksums}))

    def test_valid_backup(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            self.fixture(path)
            self.assertTrue(validate_backup(path)["complete"])

    def test_private_reports_required_for_v3(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            self.fixture(path)
            manifest_path = path / "manifest.json"
            manifest = json.loads(manifest_path.read_text())
            manifest["format"] = 3
            for key in ("archives", "archive-credentials"):
                filename = key + ".tar.gz"
                (path / filename).write_bytes((path / "assets.tar.gz").read_bytes())
                manifest["volumes"][key] = filename
                manifest["checksums"][filename] = hashlib.sha256((path / filename).read_bytes()).hexdigest()
            manifest_path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "private security reports"):
                validate_backup(path)
            filename = "security-reports.tar.gz"
            (path / filename).write_bytes((path / "assets.tar.gz").read_bytes())
            manifest["volumes"]["security-reports"] = filename
            manifest["checksums"][filename] = hashlib.sha256((path / filename).read_bytes()).hexdigest()
            manifest_path.write_text(json.dumps(manifest))
            self.assertTrue(validate_backup(path)["complete"])

    def test_corruption_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            self.fixture(path)
            (path / "assets.tar.gz").write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                validate_backup(path)

    def test_archive_storage_required_for_v2(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            self.fixture(path)
            manifest_path = path / "manifest.json"
            manifest = json.loads(manifest_path.read_text())
            manifest["format"] = 2
            manifest_path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "archive storage"):
                validate_backup(path)
            for key in ("archives", "archive-credentials"):
                filename = key + ".tar.gz"
                (path / filename).write_bytes((path / "assets.tar.gz").read_bytes())
                manifest["volumes"][key] = filename
                manifest["checksums"][filename] = hashlib.sha256((path / filename).read_bytes()).hexdigest()
            manifest_path.write_text(json.dumps(manifest))
            self.assertTrue(validate_backup(path)["complete"])

    def test_archive_escape_rejected(self):
        for member, link in [("../../root/.ssh/key", False), ("/etc/passwd", False), ("link", True)]:
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp)
                self.fixture(path, member, link)
                with self.assertRaises(ValueError):
                    validate_backup(path)

    def test_relative_paths(self):
        for value in ("../file", "/file", "source/../../file", "C:\\file"):
            self.assertFalse(safe_relative(value))
        self.assertTrue(safe_relative("source/.env"))


if __name__ == "__main__":
    unittest.main()
