"""Exercise stable rollback without contacting GitHub."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
import publish_site_release as publisher


class ManifestRollbackTests(unittest.TestCase):
    def test_interrupted_manifest_replacement(self):
        filename = "package-feed.json"
        for state in ("missing", "unchanged", "accepted", "unexpected", "wrong-release"):
            with self.subTest(state=state), TemporaryDirectory() as root:
                previous = Path(root) / "previous"
                staged = Path(root) / "staged"
                previous.mkdir()
                staged.mkdir()
                old = previous / filename
                new = staged / filename
                old.write_text('{"schema":2,"build_state":{},"packages":[]}', encoding="utf-8")
                new.write_text('{"schema":2,"build_state":{},"packages":[],"updated":true}', encoding="utf-8")
                old_sha = publisher.sha256_file(old)
                old_entry = {"digest": "sha256:" + old_sha, "size": old.stat().st_size}
                inventory = {filename: old_entry}
                uploads = []

                def upload(repo, file, current, mutable):
                    uploads.append(file)
                    if file == new:
                        if state == "missing":
                            inventory.clear()
                        elif state == "accepted":
                            inventory[filename] = {
                                "digest": "sha256:" + publisher.sha256_file(new),
                                "size": new.stat().st_size,
                            }
                        elif state == "unexpected":
                            inventory[filename] = {"digest": "sha256:" + "f" * 64}
                        raise RuntimeError("upload interrupted")
                    inventory[filename] = old_entry

                def assets(_):
                    release_id = 2 if uploads and state == "wrong-release" else 1
                    return release_id, dict(inventory)

                with patch.object(publisher, "assets", side_effect=assets), patch.object(
                    publisher, "upload", side_effect=upload
                ):
                    with self.assertRaisesRegex(RuntimeError, "upload interrupted"):
                        publisher.publish("fixture/repo", staged, previous, old_sha, True)

                if state == "unexpected":
                    self.assertEqual(uploads, [new])
                    self.assertNotEqual(inventory[filename], old_entry)
                elif state == "wrong-release":
                    self.assertEqual(uploads, [new])
                    self.assertEqual(inventory[filename], old_entry)
                else:
                    self.assertEqual(uploads, [new, old])
                    self.assertEqual(inventory[filename], old_entry)


    def test_retired_payload_is_restored_and_verified(self):
        with TemporaryDirectory() as root:
            previous = Path(root) / "previous"
            staged = Path(root) / "staged"
            previous.mkdir()
            staged.mkdir()
            filename = "example_1.0-r1_all_openwrt-25.12.ipk"
            payload = previous / filename
            payload.write_bytes(b"fixture")
            old = previous / "package-feed.json"
            old.write_text(json.dumps({"schema": 2, "build_state": {}, "packages": [
                {"name": filename, "size": payload.stat().st_size, "sha256": publisher.sha256_file(payload)}
            ]}), encoding="utf-8")
            new = staged / old.name
            new.write_text('{"schema":2,"build_state":{},"packages":[]}', encoding="utf-8")

            def entry(file):
                return {"id": 9, "digest": "sha256:" + publisher.sha256_file(file), "size": file.stat().st_size}

            original = {old.name: entry(old), filename: entry(payload)}
            inventory = dict(original)
            observations = []

            def assets(_):
                observations.append(dict(inventory))
                return 1, dict(inventory)

            def upload(repo, file, current, mutable):
                inventory[file.name] = entry(file)

            def delete(*args):
                self.assertEqual(args[-1], "repos/fixture/repo/releases/assets/9")
                inventory.pop(filename)
                raise RuntimeError("cleanup interrupted")

            with patch.object(publisher, "assets", side_effect=assets), patch.object(
                publisher, "upload", side_effect=upload
            ), patch.object(publisher, "gh", side_effect=delete):
                with self.assertRaisesRegex(RuntimeError, "cleanup interrupted"):
                    publisher.publish("fixture/repo", staged, previous, publisher.sha256_file(old), True)

            self.assertTrue(any(filename not in snapshot for snapshot in observations))
            self.assertEqual(observations[-1], original)


if __name__ == "__main__":
    unittest.main()
