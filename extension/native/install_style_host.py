"""Register the Watson.ai style host for one unpacked Chrome extension ID."""

import argparse
import json
import os
import re
import secrets
import shlex
import sys
import tempfile
from hashlib import sha256
from pathlib import Path

from style_protocol import HOST_NAME, TOKEN_NAME, read_token


def write_file(path, data, mode):
    descriptor, temp = tempfile.mkstemp(dir=path.parent, prefix="." + path.name + ".")
    try:
        with os.fdopen(descriptor, "wb") as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(data)
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def ensure_token(path):
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        read_token(path)
        return
    with os.fdopen(fd, "w", encoding="ascii") as stream:
        stream.write(secrets.token_urlsafe(32) + "\n")


def browser_directory(browser):
    if sys.platform == "darwin":
        locations = {
            "chrome": "Google/Chrome",
            "chromium": "Chromium",
            "chrome-testing": "Google/ChromeForTesting",
        }
        return Path.home() / "Library/Application Support" / locations[browser] / "NativeMessagingHosts"
    if sys.platform == "linux":
        config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        locations = {"chrome": "google-chrome", "chromium": "chromium", "chrome-testing": "google-chrome-for-testing"}
        return config / locations[browser] / "NativeMessagingHosts"
    raise ValueError("Use --host-directory for this browser installation")


def support_directory():
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Watson.ai/NativeHost"
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return data / "watson-ai" / "NativeHost"


def host_token_file(token: Path, support: Path) -> Path:
    # A Chrome native process cannot read macOS-protected user folders such as Downloads.
    if sys.platform == "darwin":
        home = Path.home().resolve()
        source = token.resolve()
        if any(source.is_relative_to(home / folder) for folder in ("Desktop", "Documents", "Downloads")):
            browser_token = support / TOKEN_NAME
            write_file(browser_token, read_token(token) + b"\n", 0o600)
            return browser_token
    return token


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--extension-id", required=True, help="ID from chrome://extensions (32 characters)")
    parser.add_argument("--token-file", required=True, type=Path)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--browser", choices=("chrome", "chromium", "chrome-testing"), default="chrome")
    parser.add_argument("--host-directory", type=Path, help="Override the browser's NativeMessagingHosts directory")
    parser.add_argument("--support-directory", type=Path, help="Override the private directory for host runtime files")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-p]{32}", args.extension_id) or not 0 < args.port <= 65535:
        parser.error("Provide the extension ID and a valid Bratan port")

    directory = (args.host_directory or browser_directory(args.browser)).expanduser().resolve()
    token = args.token_file.expanduser().absolute()
    if not token.parent.is_dir():
        parser.error("The existing Bratan data directory must exist")

    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    support_root = (args.support_directory or support_directory()).expanduser().resolve()
    registration = sha256(os.fsencode(directory) + b"\0" + args.extension_id.encode()).hexdigest()[:20]
    support = support_root / registration
    support_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    support.mkdir(mode=0o700, exist_ok=True)
    if support.is_symlink() or support.stat().st_uid != os.getuid() or support.stat().st_mode & 0o077:
        parser.error("The installed host's support directory must be private")

    ensure_token(token)
    local_token = host_token_file(token, support)
    source = Path(__file__).parent
    for name in ("style_host.py", "style_protocol.py"):
        write_file(support / name, (source / name).read_bytes(), 0o600)
    config_path = support / "config.json"
    config = {"extensionId": args.extension_id, "port": args.port, "tokenFile": str(local_token)}
    write_file(config_path, (json.dumps(config, indent=2) + "\n").encode(), 0o600)

    launcher = support / "run"
    interpreter = str(Path(sys.executable).resolve())
    command = shlex.join([interpreter, "-B", str(support / "style_host.py"), "--config", str(config_path)])
    write_file(launcher, ('#!/bin/sh\nexec ' + command + ' "$@"\n').encode(), 0o700)
    manifest_path = directory / (HOST_NAME + ".json")
    manifest = {
        "name": HOST_NAME,
        "description": "Watson.ai local Telegram style collection",
        "path": str(launcher),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{args.extension_id}/"],
    }
    write_file(manifest_path, (json.dumps(manifest, indent=2) + "\n").encode(), 0o600)
    print(manifest_path)


if __name__ == "__main__":
    main()
