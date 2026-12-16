#!/usr/bin/env python3
"""Shared, standard-library-only helpers for RustWRT CI."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
import urllib.request
from pathlib import Path
from typing import Any, Iterable

USER_AGENT = "rustwrt-packages-ci/1"
SAFE_ID = re.compile(r"[^a-zA-Z0-9._+-]+")


def load_json(path: os.PathLike[str] | str, default: Any = None) -> Any:
    candidate = Path(path)
    if not candidate.exists():
        return default
    return json.loads(candidate.read_text(encoding="utf-8-sig"))


def save_json(path: os.PathLike[str] | str, value: Any) -> None:
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=destination.parent, delete=False) as handle:
        handle.write(payload)
        temporary = Path(handle.name)
    temporary.replace(destination)


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: os.PathLike[str] | str) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_id(value: str) -> str:
    return SAFE_ID.sub("-", value).strip("-")


def fetch_bytes(url: str, limit: int = 32 * 1024 * 1024) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=45) as response:
        payload = response.read(limit + 1)
    if len(payload) > limit:
        raise ValueError(f"response exceeds {limit} bytes: {url}")
    return payload


def fetch_text(url: str, limit: int = 32 * 1024 * 1024) -> str:
    return fetch_bytes(url, limit).decode("utf-8")


def fetch_json(url: str, limit: int = 32 * 1024 * 1024) -> Any:
    return json.loads(fetch_text(url, limit))


def href_directories(index: str) -> list[str]:
    values = re.findall(r'href=["\']([^"\'/]+/)["\']', index, flags=re.I)
    return sorted({value[:-1] for value in values if value not in {"../", "./"}})


def href_files(index: str) -> list[str]:
    values = re.findall(r'href=["\']([^"\'/]+)["\']', index, flags=re.I)
    return sorted({value for value in values if value not in {"..", "."}})


def version_key(value: str) -> tuple[int, ...]:
    return tuple(int(piece) for piece in re.findall(r"\d+", value))


def run(command: list[str], cwd: os.PathLike[str] | str | None = None, check: bool = True,
        env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=cwd,
        check=check,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )


def tree_hash(root: Path, directories: Iterable[str], extra: Any = None) -> str:
    digest = hashlib.sha256()
    for relative_directory in sorted(set(directories)):
        directory = root / relative_directory
        if not directory.exists():
            raise FileNotFoundError(directory)
        for path in sorted(item for item in directory.rglob("*") if item.is_file()):
            relative = path.relative_to(root).as_posix()
            if any(part in {".git", "__pycache__", ".pytest_cache", ".ruff_cache"} for part in path.parts):
                continue
            digest.update(relative.encode() + b"\0")
            digest.update(path.read_bytes())
            digest.update(b"\0")
    if extra is not None:
        digest.update(canonical_json(extra))
    return digest.hexdigest()