"""Private protocol shared by the Chrome host and the local Bratan adapter."""

import json
import os
import re
import stat
from pathlib import Path

HOST_NAME = "ai.watson.telegram_style"
ENDPOINT = "/api/local/watson/style"
TOKEN_NAME = "watson-style.token"
MAX_SAMPLES = 10_000
MAX_TEXT = 4096
MAX_BATCH = 32
MAX_FRAME = 1024 * 1024
ERROR_CODES = {
    "not_configured", "unavailable", "session_not_ready", "busy", "cancelled", "protocol",
}
DONE_REASONS = {"limit", "exhausted", "rate_limited", "timeout"}


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def read_private(path: Path, limit: int) -> bytes:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise OSError("Private file required")
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise OSError("Private file exceeds maximum size")
        return data


def read_token(path: Path) -> bytes:
    token = read_private(path, 129).strip()
    if not re.fullmatch(rb"[A-Za-z0-9_-]{43,128}", token):
        raise OSError("Invalid local token")
    return token
