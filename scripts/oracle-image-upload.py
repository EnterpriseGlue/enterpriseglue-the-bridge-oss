#!/usr/bin/env python3
"""Stage one scanned Oracle image by digest. Never assign a stable release tag."""

import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

OCI = "application/vnd.oci.image."
MANIFEST = OCI + "manifest.v1+json"
UNKNOWN_BLOB = "Error response from registry: blob unknown: unknown blob"


class RejectedBlob(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def prepare(archive, image_id, arch, work):
    # docker image save supplies manifest.json even when the OCI index is nested.
    # Treat member names as lookup keys only. Never unpack paths from the archive.
    with gzip.open(archive, "rb") as source, tempfile.TemporaryFile(dir=work) as raw:
        shutil.copyfileobj(source, raw)
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:") as saved:
            files = {m.name: m for m in saved if m.isfile()}
            require(len(files) == sum(m.isfile() for m in saved), "Ambiguous archive members")
            entry, = json.load(saved.extractfile(files["manifest.json"]))
            config = saved.extractfile(files[entry["Config"]]).read()
            require(sha(config) == image_id, "Archive differs from scanned image ID")
            meta = json.loads(config)
            require(meta["os"] == "linux" and meta["architecture"] == arch, "Wrong image platform")
            diffs = meta["rootfs"]["diff_ids"]
            require(meta["rootfs"]["type"] == "layers" and diffs and len(diffs) == len(entry["Layers"]),
                    "Invalid image rootfs or layer count")
            (work / image_id[7:]).write_bytes(config)
            layers = []
            for n, (member, expected) in enumerate(zip(entry["Layers"], diffs)):
                src = saved.extractfile(files[member])
                if src.peek(2)[:2] == b"\x1f\x8b":
                    src = gzip.GzipFile(fileobj=src)
                diff = hashlib.sha256()
                temp = work / "layer.gz"
                with temp.open("wb") as out, gzip.GzipFile(
                        filename="", fileobj=out, mode="wb", mtime=0, compresslevel=3) as compressed:
                    while block := src.read(1024 * 1024):
                        diff.update(block)
                        compressed.write(block)
                require("sha256:" + diff.hexdigest() == expected, f"Layer {n} differs from scanned rootfs")
                with temp.open("rb") as file:
                    digest = hashlib.file_digest(file, "sha256").hexdigest()
                layers.append(dict(mediaType=OCI + "layer.v1.tar+gzip", size=temp.stat().st_size,
                                   digest="sha256:" + digest))
                temp.replace(work / digest)
    return dict(schemaVersion=2, mediaType=MANIFEST, layers=layers,
                config=dict(mediaType=OCI + "config.v1+json", size=len(config), digest=image_id))


def oras(*args):
    result = subprocess.run(["oras", *args], capture_output=True, text=True, timeout=300)
    if result.returncode:
        # Keep registry URLs containing upload tokens out of CI logs.
        error = result.stderr.strip()
        if result.returncode == 1 and not result.stdout:
            if args[:2] == ("blob", "push") and error == UNKNOWN_BLOB:
                raise RejectedBlob("Registry rejected blob")
            if args[0] == "resolve" and error == (
                    f"Error response from registry: failed to resolve digest: {args[-1]}: not found"):
                return None
            if args[:2] == ("blob", "fetch") and error == (
                    f"Error response from registry: {args[-1]}: not found"):
                return None
        subject = args[-2] if "push" in args else args[-1]
        raise RuntimeError(f"Unconfirmed ORAS {args[0]} result for {subject}. Inspect the registry before recovery.")
    return result.stdout.strip()


def confirm(read, expected):
    for delay in (0, 1, 2, 4):
        if delay:
            time.sleep(delay)
        observed = read()
        if observed is not None:
            require(observed == expected, f"Registry descriptor mismatch for {expected}")
            return True
    return False


def stage_blob(repository, descriptor, work):
    digest = descriptor["digest"]
    ref = repository + "@" + digest
    expected = (digest, descriptor["size"])

    def read():
        value = oras("blob", "fetch", "--descriptor", ref)
        if value is not None:
            obj = json.loads(value)
            return obj["digest"], obj["size"]

    for attempt in range(2):
        try:
            oras("blob", "push", "--descriptor", ref, str(work / digest[7:]))
        except RejectedBlob as e:
            if confirm(read, expected):
                return
            if attempt:
                raise RuntimeError(f"{digest} rejected twice. No manifest was submitted.") from e
            print(f"Registry rejected {digest} and confirmed it missing. Resending only this blob.",
                  file=sys.stderr)
        else:
            require(confirm(read, expected), f"{digest} not visible after upload. No manifest submitted.")
            return


def publish(target, manifest, work):
    repository, _ = target.rsplit(":", 1)
    require(oras("resolve", target) is None, "Refusing to overwrite an architecture tag")
    for item in [manifest["config"], *manifest["layers"]]:
        stage_blob(repository, item, work)
    body = json.dumps(manifest, separators=(",", ":")).encode()
    file = work / "manifest.json"
    file.write_bytes(body)
    require(oras("resolve", target) is None, "Architecture tag appeared during upload")
    result = json.loads(oras("manifest", "push", "--descriptor", target, str(file)))
    require(result["digest"] == sha(body) and confirm(lambda: oras("resolve", target), sha(body)),
            "Cannot verify architecture manifest. Do not sign or promote.")
    return repository + "@" + sha(body)


def main(archive, image_id, arch, target):
    require(arch in ("amd64", "arm64"), "Unsupported architecture")
    workflow = os.environ.get("GITHUB_WORKFLOW_REF", "")
    root = "EnterpriseGlue/enterpriseglue-the-bridge-oss/.github/workflows/"
    suffix = f"-{arch}-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}"
    if workflow == root + "oracle-image-release.yml@refs/heads/main":
        tag = os.environ["RELEASE_TAG"]
        require(re.fullmatch(r"v\d+\.\d+\.\d+", tag), "Invalid release version")
        expected = "ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle:" + tag
    else:
        require(workflow.startswith(root + "release-canary.yml@refs/heads/"), "Untrusted publisher")
        expected = "ghcr.io/enterpriseglue/enterpriseglue-release-canary-backend:oracle-upload"
    require(target == expected + suffix, "Unexpected architecture destination")
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        manifest = prepare(archive, image_id, arch, work)
        print(publish(target, manifest, work))


if __name__ == "__main__":
    main(*sys.argv[1:])
