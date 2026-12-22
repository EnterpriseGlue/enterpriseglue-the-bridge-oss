#!/usr/bin/env python3
"""Exercise the actual Oracle uploader against deterministic registry responses."""

import gzip
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("upload", Path(__file__).with_name("oracle-image-upload.py"))
upload = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upload)

REPO = "ghcr.io/enterpriseglue/enterpriseglue-release-canary-backend"
TARGET = REPO + ":oracle-upload-arm64-45-1"


class OracleUpload(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.image = self.work / "retained.tar.gz"
        self.layers = [b"a" * 1234, b"b" * 4567]
        self.config = json.dumps(dict(os="linux", architecture="arm64", rootfs=dict(
            type="layers", diff_ids=list(map(upload.sha, self.layers))))).encode()
        self.image_id = upload.sha(self.config)
        self.archive()
        self.request = patch.object(upload.subprocess, "run").start()
        patch.object(upload.time, "sleep").start()
        self.addCleanup(patch.stopall)
        self.commands = []
        self.remote = {}
        self.tag = None
        self.request.side_effect = self.registry

    def archive(self):
        names = ["layer.tar", "compressed"]
        record = json.dumps([dict(Config="config.json", Layers=names)]).encode()
        with tarfile.open(self.image, "w:gz") as t:
            for name, value in [("manifest.json", record), ("config.json", self.config),
                                (names[0], self.layers[0]), (names[1], gzip.compress(self.layers[1]))]:
                item = tarfile.TarInfo(name)
                item.size = len(value)
                t.addfile(item, io.BytesIO(value))

    def registry(self, cmd, **kwargs):
        self.commands.append(cmd)
        if cmd[1] == "resolve":
            if self.tag is None:
                return self.error("failed to resolve digest: " + TARGET + ": not found")
            return subprocess.CompletedProcess(cmd, 0, self.tag)
        if cmd[1:3] == ["blob", "push"]:
            data = Path(cmd[-1]).read_bytes()
            self.assertEqual(cmd[-2], REPO + "@" + upload.sha(data))
            self.remote[cmd[-2]] = data
            return subprocess.CompletedProcess(cmd, 0, "{}")
        if cmd[1:3] == ["blob", "fetch"]:
            if cmd[-1] not in self.remote:
                return self.error(cmd[-1] + ": not found")
            data = self.remote[cmd[-1]]
            return subprocess.CompletedProcess(cmd, 0, json.dumps(dict(digest=upload.sha(data), size=len(data))))
        self.assertEqual(cmd[1:3], ["manifest", "push"])
        self.assertEqual(cmd[-2], TARGET)
        data = Path(cmd[-1]).read_bytes()
        manifest = json.loads(data)
        self.assertEqual(manifest["config"]["digest"], self.image_id)
        self.assertEqual([gzip.decompress(self.remote[REPO + "@" + l["digest"]])
                          for l in manifest["layers"]], self.layers)
        self.tag = upload.sha(data)
        return subprocess.CompletedProcess(cmd, 0, json.dumps(dict(digest=self.tag)))

    def error(self, detail):
        return subprocess.CompletedProcess([], 1, "", "Error response from registry: " + detail)

    def publish(self):
        return upload.publish(TARGET, upload.prepare(self.image, self.image_id, "arm64", self.work), self.work)

    def reject(self, cmd, **kwargs):
        if cmd[1:3] == ["blob", "push"] and len(self.remote) == 1:
            return self.error("blob unknown: unknown blob")
        return self.registry(cmd)

    def test_only_confirmed_missing_rejected_layer_is_resent(self):
        first = True

        def reject_once(cmd, **kwargs):
            nonlocal first
            if first and cmd[1:3] == ["blob", "push"] and len(self.remote) == 1:
                first = False
                return self.reject(cmd)
            return self.registry(cmd)
        self.request.side_effect = reject_once
        self.assertEqual(self.publish(), REPO + "@" + self.tag)
        sent = [c.args[0][-2] for c in self.request.call_args_list if c.args[0][1:3] == ["blob", "push"]]
        self.assertEqual(len(sent), 4)
        self.assertEqual(sent[1], sent[2])
        self.assertEqual(len(set(sent)), 3)

    def test_accepted_blob_can_become_visible_after_a_rejection(self):
        delay = 2

        def delayed(cmd, **kwargs):
            nonlocal delay
            if delay and cmd[1:3] == ["blob", "fetch"]:
                delay -= 1
                return self.error(cmd[-1] + ": not found")
            result = self.registry(cmd)
            if delay and cmd[1:3] == ["blob", "push"]:
                return self.error("blob unknown: unknown blob")
            return result
        self.request.side_effect = delayed
        self.publish()
        self.assertEqual(sum(cmd[1:3] == ["blob", "push"] for cmd in self.commands), 3)

    def test_persistent_rejection_stops_before_manifest(self):
        self.request.side_effect = self.reject
        with self.assertRaisesRegex(RuntimeError, "rejected twice"):
            self.publish()
        self.assertIsNone(self.tag)
        self.assertEqual(sum(c.args[0][1:3] == ["blob", "push"] for c in self.request.call_args_list), 3)

    def test_uncertain_push_or_read_never_repeats_a_write(self):
        for message in ["denied", "timeout", "wrong@sha256:abc: not found", "unknown blob"]:
            with self.subTest(message=message):
                self.request.reset_mock()
                self.request.side_effect = [self.error("failed to resolve digest: " + TARGET + ": not found"),
                                            self.error(message)]
                with self.assertRaises(RuntimeError):
                    self.publish()
                self.assertEqual(self.request.call_count, 2)

    def test_no_manifest_for_missing_or_wrong_remote_blob(self):
        for result in [None, b"altered"]:
            def inconsistent(cmd, **kwargs):
                if cmd[1:3] == ["blob", "fetch"]:
                    if result is None:
                        return self.error(cmd[-1] + ": not found")
                    self.remote[cmd[-1]] = result
                return self.registry(cmd)
            self.request.side_effect = inconsistent
            with self.assertRaises(ValueError):
                self.publish()
            self.assertIsNone(self.tag)

    def test_corrupted_layer_wrong_platform_or_scanned_id_prevent_writes(self):
        for image, platform in [(self.image_id, "amd64"), (upload.sha(b"x"), "arm64")]:
            with self.assertRaises(ValueError):
                upload.prepare(self.image, image, platform, self.work)
        self.layers[0] = b"changed"
        self.archive()
        with self.assertRaisesRegex(ValueError, "rootfs"):
            self.publish()
        self.request.assert_not_called()

    def test_existing_tag_and_conflicting_tag_during_upload_are_preserved(self):
        for point in (1, 2):
            seen = 0
            self.tag = None

            def conflict(cmd, **kwargs):
                nonlocal seen
                if cmd[1] == "resolve":
                    seen += 1
                    if seen == point:
                        self.tag = upload.sha(b"existing")
                return self.registry(cmd)
            self.request.side_effect = conflict
            with self.assertRaisesRegex(ValueError, "tag"):
                self.publish()
            self.assertEqual(self.tag, upload.sha(b"existing"))

    def test_manifest_digest_conflict_never_repeats_a_manifest_write(self):
        def changed(cmd, **kwargs):
            result = self.registry(cmd)
            if cmd[1:3] == ["manifest", "push"]:
                self.tag = upload.sha(b"unexpected")
            return result
        self.request.side_effect = changed
        with self.assertRaisesRegex(ValueError, "mismatch"):
            self.publish()
        self.assertEqual(sum(cmd[1:3] == ["manifest", "push"] for cmd in self.commands), 1)

    def test_protected_control_only_permits_this_runs_architecture_tag(self):
        target = "ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle:v1.2.3"
        workflow = "EnterpriseGlue/enterpriseglue-the-bridge-oss/.github/workflows/oracle-image-release.yml@refs/heads/"
        with patch.dict(upload.os.environ, {
                "GITHUB_WORKFLOW_REF": workflow + "main", "RELEASE_TAG": "v1.2.3",
                "GITHUB_RUN_ID": "45", "GITHUB_RUN_ATTEMPT": "1"}):
            for invalid in [target, target + "-amd64-45-1", target + "-arm64-45-2", TARGET]:
                with self.assertRaisesRegex(ValueError, "destination"):
                    upload.main(self.image, self.image_id, "arm64", invalid)
            self.request.assert_not_called()
            with patch.object(upload, "publish", return_value="verified") as publish:
                upload.main(self.image, self.image_id, "arm64", target + "-arm64-45-1")
                publish.assert_called_once()
                upload.os.environ["GITHUB_WORKFLOW_REF"] = workflow + "other"
                with self.assertRaisesRegex(ValueError, "Untrusted"):
                    upload.main(self.image, self.image_id, "arm64", target + "-arm64-45-1")
                publish.assert_called_once()

    def test_canary_cannot_target_release_repository_or_alias(self):
        with patch.dict(upload.os.environ, {
                "GITHUB_WORKFLOW_REF": "EnterpriseGlue/enterpriseglue-the-bridge-oss/.github/workflows/release-canary.yml@refs/heads/main",
                "GITHUB_RUN_ID": "45", "GITHUB_RUN_ATTEMPT": "1"}):
            for target in [REPO + ":latest", TARGET.replace("release-canary-backend", "the-bridge-oss-backend-oracle")]:
                with self.assertRaisesRegex(ValueError, "destination"):
                    upload.main(self.image, self.image_id, "arm64", target)
            self.request.assert_not_called()
            upload.main(self.image, self.image_id, "arm64", TARGET)


if __name__ == "__main__":
    unittest.main()
