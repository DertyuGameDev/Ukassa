"""Chrome Native Messaging client for the loopback Bratan style endpoint."""

import argparse
import http.client
import json
import os
import re
import socket
import struct
import sys
import threading
from pathlib import Path

from style_protocol import (
    DONE_REASONS, ENDPOINT, ERROR_CODES, MAX_BATCH, MAX_FRAME, MAX_SAMPLES, MAX_TEXT,
    encode, read_private, read_token,
)

HEADER = struct.Struct("=I")
INPUT_LIMIT = 8192
READ_TIMEOUT = 30


class ProtocolError(Exception):
    pass


def read_exact(fd, length):
    data = bytearray()
    while len(data) < length:
        chunk = os.read(fd, length - len(data))
        if not chunk:
            raise EOFError
        data.extend(chunk)
    return data


def read_message(fd):
    length, = HEADER.unpack(read_exact(fd, HEADER.size))
    if not 0 < length <= INPUT_LIMIT:
        raise ProtocolError
    try:
        value = json.loads(read_exact(fd, length))
    except (ValueError, RecursionError) as exc:
        raise ProtocolError from exc
    if not isinstance(value, dict):
        raise ProtocolError
    return value


def send_message(output, message):
    data = encode(message)
    if len(data) >= MAX_FRAME:
        raise ProtocolError
    output.write(HEADER.pack(len(data)))
    output.write(data)
    output.flush()


def checked_event(value, count, limit):
    if not isinstance(value, dict):
        raise ProtocolError
    kind = value.get("kind")
    if kind == "error" and value.get("code") in ERROR_CODES:
        return {"kind": "error", "code": value["code"]}, count
    if kind not in {"batch", "progress", "done"}:
        raise ProtocolError

    reported = value.get("count")
    dialogs = value.get("dialogs")
    if type(reported) is not int or type(dialogs) is not int or not 0 <= reported <= limit or dialogs < 0:
        raise ProtocolError
    event = {"kind": kind, "count": reported, "dialogs": dialogs}

    if kind == "batch":
        samples = value.get("samples")
        if (not isinstance(samples, list) or not 0 < len(samples) <= MAX_BATCH
                or reported != count + len(samples)
                or any(not isinstance(text, str) or not 0 < len(text) <= MAX_TEXT
                       or not text.strip() for text in samples)):
            raise ProtocolError
        event["samples"] = samples
        return event, reported

    if reported != count:
        raise ProtocolError
    if kind == "done":
        reason = value.get("reason")
        complete = reason == "limit" and count == limit
        if reason not in DONE_REASONS or value.get("complete") is not complete:
            raise ProtocolError
        event.update({"reason": reason, "complete": complete})
        retry_after = value.get("retryAfter")
        if reason == "rate_limited" and type(retry_after) is int and retry_after > 0:
            event["retryAfter"] = retry_after
    return event, count


def watch_stdin(fd, connection, cancelled):
    try:
        message = read_message(fd)
        code = "cancelled" if message == {"kind": "cancel"} else "protocol"
    except EOFError:
        code = None
    except (OSError, ProtocolError):
        code = "protocol"
    cancelled.append(code)
    try:
        connection.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


def relay(fd, output, port, token, limit):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=READ_TIMEOUT)
    cancelled = []
    code = "unavailable"
    try:
        conn.connect()
        threading.Thread(
            target=watch_stdin, args=(fd, conn.sock, cancelled), daemon=True,
        ).start()
        conn.request("POST", f"{ENDPOINT}?limit={limit}", headers={
            "X-Watson-Local-Style": token.decode("ascii"),
            "Accept": "application/x-ndjson",
        })
        with conn.getresponse() as response:
            if response.status == 503:
                code = "not_configured"
            elif response.status == 200 and response.getheader("Content-Type") == "application/x-ndjson":
                count = 0
                while not cancelled:
                    line = response.readline(MAX_FRAME)
                    if not line:
                        break
                    if not line.endswith(b"\n") or len(line) >= MAX_FRAME:
                        raise ProtocolError
                    event, count = checked_event(json.loads(line), count, limit)
                    if cancelled:
                        break
                    send_message(output, event)
                    if event["kind"] in {"done", "error"}:
                        return
    except BrokenPipeError:
        return
    except (OSError, http.client.HTTPException):
        pass
    except (ValueError, TypeError, RecursionError, ProtocolError):
        code = "protocol"
    finally:
        conn.close()
    if cancelled:
        code = cancelled[0]
    if code is not None:
        send_message(output, {"kind": "error", "code": code})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("origin")
    parser.add_argument("chrome_args", nargs="*")
    args = parser.parse_args()
    output = sys.stdout.buffer
    try:
        config = json.loads(read_private(args.config, INPUT_LIMIT))
        extension_id = config.get("extensionId", "")
        allowed_origin = f"chrome-extension://{extension_id}"
        if not re.fullmatch(r"[a-p]{32}", extension_id) or args.origin not in {allowed_origin, allowed_origin + "/"}:
            send_message(output, {"kind": "error", "code": "protocol"})
            return
        port = config.get("port")
        token_file = Path(config["tokenFile"])
        if type(port) is not int or not 0 < port <= 65535 or not token_file.is_absolute():
            raise ValueError
        token = read_token(token_file)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        send_message(output, {"kind": "error", "code": "not_configured"})
        return

    fd = sys.stdin.fileno()
    try:
        message = read_message(fd)
        limit = message.get("limit")
        if message.get("kind") != "collectStyle" or type(limit) is not int or not 0 < limit <= MAX_SAMPLES:
            raise ProtocolError
        relay(fd, output, port, token, limit)
    except (EOFError, BrokenPipeError):
        return
    except ProtocolError:
        send_message(output, {"kind": "error", "code": "protocol"})


if __name__ == "__main__":
    main()
