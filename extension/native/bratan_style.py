"""Optional, loopback-only read adapter for Bratan's existing Telegram session."""

import asyncio
import heapq
import itertools
import os
import secrets
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from telethon import errors, functions, types, utils

from bratan.daemon.telegram import STATE_LOGGED_OUT, STATE_READY, TelegramAuthError, get_telegram
from style_protocol import ENDPOINT, MAX_BATCH, MAX_SAMPLES, MAX_TEXT, TOKEN_NAME, encode, read_token

RPC_TIMEOUT = 12
SCAN_TIMEOUT = 600
REQUEST_INTERVAL = 1.0
PROGRESS_INTERVAL = 1.0
PAGE_SIZE = 100
DIALOG_ERRORS = (
    errors.ChannelPrivateError, errors.ChannelInvalidError, errors.ChatAdminRequiredError,
    errors.ChatIdInvalidError, errors.InputUserDeactivatedError, errors.PeerIdInvalidError,
    errors.PeerIdNotSupportedError,
)
FLOOD_ERRORS = (
    errors.FloodWaitError, errors.FloodPremiumWaitError,
    errors.SlowModeWaitError, errors.FloodTestPhoneWaitError,
)


class SessionUnavailable(Exception):
    pass


@dataclass
class DialogCursor:
    peer: object
    chat_id: int
    upper: int
    offset: int = 0
    history: bool = False
    finished: bool = False
    pending: deque[tuple[int, str]] = field(default_factory=deque)

    @property
    def next_time(self):
        return self.pending[0][0] if self.pending else self.upper


def timestamp(value, default):
    return int(value.timestamp()) if isinstance(value, datetime) else default


def own_text(message, author_id, chat_id):
    if not isinstance(message, types.Message) or not message.out:
        return None
    if utils.get_peer_id(message.peer_id) != chat_id:
        return None
    sender = message.from_id
    if sender is None:
        # MTProto omits the author for outgoing messages in a private chat.
        if not isinstance(message.peer_id, types.PeerUser) or message.post:
            return None
    elif not isinstance(sender, types.PeerUser) or sender.user_id != author_id:
        return None
    if (message.fwd_from or message.media or message.action or message.noforwards
            or message.via_bot_id or message.via_business_bot_id):
        return None
    text = (message.message or "").strip()
    return text if 0 < len(text) <= MAX_TEXT else None


class TelegramScan:
    def __init__(self, service):
        self.service = service
        self.client = service._require_client()
        self.next_request = 0

    async def call(self, operation, *, pace=True):
        clock = asyncio.get_running_loop()
        if pace:
            await asyncio.sleep(max(0, self.next_request - clock.time()))
        async with asyncio.timeout(RPC_TIMEOUT):
            async with self.service._lock:
                if (self.service._client is not self.client or self.service.state != STATE_READY
                        or not self.client.is_connected()):
                    raise SessionUnavailable
                threshold = self.client.flood_sleep_threshold
                try:
                    # Use the same client's lock and release it after each page. The installed
                    # Telethon can otherwise sleep and retry on short flood waits.
                    self.client.flood_sleep_threshold = 0
                    if pace:
                        self.next_request = clock.time() + REQUEST_INTERVAL
                    return await operation()
                except (errors.UnauthorizedError, errors.AuthKeyError) as exc:
                    self.service._state = STATE_LOGGED_OUT
                    raise SessionUnavailable from exc
                finally:
                    self.client.flood_sleep_threshold = threshold

    async def fill(self, cursor, author_id, snapshot):
        while True:
            if cursor.history:
                request = functions.messages.GetHistoryRequest(
                    peer=cursor.peer, offset_id=cursor.offset, offset_date=None,
                    add_offset=0, limit=PAGE_SIZE, max_id=0, min_id=0, hash=0,
                )
            else:
                request = functions.messages.SearchRequest(
                    peer=cursor.peer, q="", from_id=types.InputPeerSelf(),
                    filter=types.InputMessagesFilterEmpty(), min_date=None, max_date=None,
                    offset_id=cursor.offset, add_offset=0, limit=PAGE_SIZE,
                    max_id=0, min_id=0, hash=0,
                )
            try:
                result = await self.call(lambda: self.client(request))
                break
            except (errors.SearchQueryEmptyError, errors.FromPeerInvalidError):
                if cursor.history:
                    raise
                cursor.history = True
            except DIALOG_ERRORS:
                cursor.finished = True
                return

        messages = {
            message.id: message for message in getattr(result, "messages", ())
            if message.id > 0 and (not cursor.offset or message.id < cursor.offset)
        }
        if not messages:
            cursor.finished = True
            return
        cursor.offset = min(messages)
        cursor.finished = cursor.offset == 1
        samples = []
        for message in messages.values():
            date = timestamp(getattr(message, "date", None), cursor.upper)
            cursor.upper = min(cursor.upper, date)
            if date <= snapshot and (text := own_text(message, author_id, cursor.chat_id)):
                samples.append((date, message.id, text))
        cursor.pending.extend((date, text) for date, _, text in sorted(samples, reverse=True))


async def scan_events(service, limit):
    dialogs = count = 0
    batch = []
    yield {"kind": "progress", "count": count, "dialogs": dialogs}

    clock = asyncio.get_running_loop()
    snapshot = timestamp(datetime.now(timezone.utc), 0)
    progress_at = clock.time() + PROGRESS_INTERVAL
    sequence = itertools.count()
    queued = []
    seen = set()
    reason = "exhausted"
    retry_after = None
    try:
        async with asyncio.timeout(SCAN_TIMEOUT):
            scan = TelegramScan(service)
            author = await scan.call(scan.client.get_me)
            if author is None:
                raise SessionUnavailable

            # Telethon includes the archive by default. Allow an RPC under the same lock
            # while its iterator retrieves a page, then consume its in-memory results.
            listing = scan.client.iter_dialogs(limit=None).__aiter__()
            listing.wait_time = REQUEST_INTERVAL
            while True:
                try:
                    dialog = await scan.call(lambda: anext(listing), pace=False)
                except StopAsyncIteration:
                    break
                if dialog.id in seen:
                    continue
                seen.add(dialog.id)
                dialogs += 1
                if dialog.input_entity is not None and not getattr(dialog.entity, "noforwards", False):
                    # Telegram ignores from_id in private search. Page the history locally
                    # and require the outbound flag and author before accepting any text.
                    peer = dialog.input_entity
                    cursor = DialogCursor(
                        peer, dialog.id, min(timestamp(dialog.date, snapshot), snapshot),
                        history=isinstance(peer, (types.InputPeerUser, types.InputPeerSelf)),
                    )
                    heapq.heappush(queued, (-cursor.next_time, next(sequence), cursor))
                if clock.time() >= progress_at:
                    yield {"kind": "progress", "count": count, "dialogs": dialogs}
                    progress_at = clock.time() + PROGRESS_INTERVAL

            # Fetch a dialog's next page only if it can contain the newest remaining text.
            # Unread, service and attachment rows can advance the cursor without entering it.
            while queued and count < limit:
                _, _, cursor = heapq.heappop(queued)
                if cursor.pending:
                    _, text = cursor.pending.popleft()
                    batch.append(text)
                    count += 1
                else:
                    await scan.fill(cursor, author.id, snapshot)
                if cursor.pending or not cursor.finished:
                    heapq.heappush(queued, (-cursor.next_time, next(sequence), cursor))
                if len(batch) == MAX_BATCH or clock.time() >= progress_at:
                    if batch:
                        yield {"kind": "batch", "samples": batch, "count": count, "dialogs": dialogs}
                        batch = []
                    else:
                        yield {"kind": "progress", "count": count, "dialogs": dialogs}
                    progress_at = clock.time() + PROGRESS_INTERVAL

            if count == limit:
                reason = "limit"
    except FLOOD_ERRORS as exc:
        reason = "rate_limited"
        retry_after = max(1, int(exc.seconds))
    except TimeoutError:
        reason = "timeout"
    except (SessionUnavailable, TelegramAuthError, errors.UnauthorizedError, errors.AuthKeyError):
        yield {"kind": "error", "code": "session_not_ready"}
        return
    except (OSError, ValueError, errors.RPCError):
        yield {"kind": "error", "code": "unavailable"}
        return

    if batch:
        yield {"kind": "batch", "samples": batch, "count": count, "dialogs": dialogs}
    done = {
        "kind": "done", "reason": reason, "complete": reason == "limit",
        "count": count, "dialogs": dialogs,
    }
    if retry_after is not None:
        done["retryAfter"] = retry_after
    yield done


def install_route(app: FastAPI, *, port: int, token_file: Path, service=get_telegram):
    active = asyncio.Lock()

    @app.post(ENDPOINT, include_in_schema=False)
    async def collect(request: Request, limit: int = Query(MAX_SAMPLES, ge=1, le=MAX_SAMPLES)):
        headers = request.headers
        if (request.client is None or request.client.host != "127.0.0.1"
                or headers.get("host") != f"127.0.0.1:{port}"
                or "origin" in headers or "sec-fetch-site" in headers):
            raise HTTPException(403, "forbidden")
        if headers.get("content-length", "0") != "0" or "transfer-encoding" in headers:
            raise HTTPException(400, "bad_request")
        try:
            expected = read_token(token_file)
        except OSError:
            raise HTTPException(503, "not_configured") from None
        supplied = headers.get("x-watson-local-style", "").encode("latin-1")
        if not secrets.compare_digest(supplied, expected):
            raise HTTPException(401, "unauthorized")

        async def stream():
            if active.locked():
                yield encode({"kind": "error", "code": "busy"}) + b"\n"
                return
            async with active:
                async for event in scan_events(service(), limit):
                    yield encode(event) + b"\n"

        return StreamingResponse(
            stream(), media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )


def main():
    from bratan.daemon import app as daemon

    settings = daemon.get_settings()
    if settings.host != "127.0.0.1":
        raise SystemExit("Watson.ai style adapter requires BRATAN_HOST=127.0.0.1")
    token_path = Path(os.environ.get(
        "WATSON_BRATAN_STYLE_TOKEN_FILE", str(settings.data_dir / TOKEN_NAME)
    )).expanduser()
    install_route(daemon.app, port=settings.port, token_file=token_path)
    daemon.main()


if __name__ == "__main__":
    main()
