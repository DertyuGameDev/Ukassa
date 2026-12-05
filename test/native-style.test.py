"""Bratan style adapter checks. Run with the existing Bratan virtualenv."""

import asyncio
import json
import os
import socket
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import uvicorn
from fastapi import FastAPI
from telethon import errors, functions, types, utils

NATIVE = Path(__file__).resolve().parents[1] / "extension" / "native"
sys.path.insert(0, str(NATIVE))

from bratan_style import ENDPOINT, STATE_READY, install_route, scan_events  # noqa: E402
from install_style_host import host_token_file  # noqa: E402

AUTHOR = 123
EXTENSION = "a" * 32
HEADER = struct.Struct("=I")
DATE = datetime(2025, 6, 1, tzinfo=timezone.utc)


def text_message(peer, number, value, *, sender=AUTHOR, outgoing=True, **flags):
    return types.Message(
        id=number, peer_id=peer, date=DATE + timedelta(seconds=number), message=value,
        out=outgoing, from_id=types.PeerUser(sender) if sender is not None else None, **flags,
    )


class Dialogs:
    def __init__(self, items):
        self.items = iter(items)

    def __aiter__(self):
        return self

    async def __anext__(self):
        item = next(self.items, None)
        if item is None:
            raise StopAsyncIteration
        return item


class Telegram:
    flood_sleep_threshold = 60

    def __init__(self, chats, *, block=False, flood=False):
        self.chats = chats
        self.block = block
        self.flood = flood
        self.entered = asyncio.Event()
        self.stopped = asyncio.Event()
        self.requests = []

    def is_connected(self):
        return True

    async def get_me(self):
        return SimpleNamespace(id=AUTHOR)

    def iter_dialogs(self, *, limit):
        assert limit is None
        return Dialogs([
            SimpleNamespace(id=chat_id, input_entity=peer, entity=entity, date=messages[0].date)
            for chat_id, (peer, entity, messages) in self.chats.items()
        ])

    async def __call__(self, request):
        assert self.flood_sleep_threshold == 0
        assert type(request) in {
            functions.messages.GetHistoryRequest, functions.messages.SearchRequest,
        }
        if isinstance(request, functions.messages.SearchRequest):
            assert isinstance(request.from_id, types.InputPeerSelf)
        self.requests.append(request)
        if self.block:
            self.entered.set()
            try:
                await asyncio.Future()
            finally:
                self.stopped.set()
        if self.flood:
            raise errors.FloodWaitError(request=request, capture=18)
        messages = self.chats[utils.get_peer_id(request.peer)][2]
        return SimpleNamespace(messages=[
            message for message in messages if not request.offset_id or message.id < request.offset_id
        ][:request.limit])


class Service:
    state = STATE_READY

    def __init__(self, client):
        self._client = client
        self._lock = asyncio.Lock()

    def _require_client(self):
        return self._client


def dialog(peer, rows, *, protected=False):
    return utils.get_peer_id(peer), (utils.get_input_peer(peer), SimpleNamespace(noforwards=protected), rows)


def fixture(*, block=False, flood=False):
    cloud = types.PeerUser(301)
    archive = types.PeerUser(302)
    group = types.PeerChat(303)
    private = types.PeerChat(304)
    rows = dict([
        (301, (types.InputPeerUser(301, 1), SimpleNamespace(noforwards=False), [
            text_message(cloud, 98, "входящее", sender=301, outgoing=False),
            text_message(cloud, 96, "исходящее без from_id", sender=None),
            text_message(cloud, 96, "исходящее без from_id", sender=None),
            text_message(cloud, 95, "подпись к фото", media=types.MessageMediaUnsupported()),
            text_message(cloud, 94, "скрыто", noforwards=True),
            text_message(cloud, 93, "автоответ", via_bot_id=99),
            text_message(cloud, 91, "исходящее из лички"),
        ])),
        (302, (types.InputPeerUser(302, 1), SimpleNamespace(noforwards=False), [
            text_message(archive, 90, "из архива"),
        ])),
        dialog(group, [
            text_message(group, 99, "из группы"),
            types.MessageService(id=97, peer_id=group, date=DATE, action=types.MessageActionPinMessage(), out=True),
            text_message(group, 92, "чужой исходящий", sender=807),
            text_message(group, 88, "пересланное", fwd_from=types.MessageFwdHeader(date=DATE)),
            text_message(group, 84, "раньше в группе"),
        ]),
        dialog(private, [text_message(private, 200, "закрытая группа")], protected=True),
    ])
    return Telegram(rows, block=block, flood=flood)


def frame(message):
    data = json.dumps(message).encode()
    return HEADER.pack(len(data)) + data


async def native_message(process):
    header = await asyncio.wait_for(process.stdout.readexactly(HEADER.size), timeout=5)
    size, = HEADER.unpack(header)
    if size >= 1024 * 1024:
        raise AssertionError("Native message exceeded Chrome's maximum")
    return json.loads(await asyncio.wait_for(process.stdout.readexactly(size), timeout=5))


class NativeStyleTests(unittest.IsolatedAsyncioTestCase):
    def test_protected_mac_token_copied_into_private_runtime(self):
        with tempfile.TemporaryDirectory() as state:
            home = Path(state)
            downloads = home / "Downloads"
            downloads.mkdir()
            support = home / "Library/Application Support/Watson.ai/NativeHost"
            support.mkdir(parents=True, mode=0o700)
            source = downloads / "bratan-style.token"
            data = b"x" * 43 + b"\n"
            source.write_bytes(data)
            source.chmod(0o600)
            shared = support.parent / "bratan-style.token"
            shared.write_bytes(data)
            shared.chmod(0o600)
            with patch("install_style_host.Path.home", return_value=home), patch("install_style_host.sys.platform", "darwin"):
                browser_token = host_token_file(source, support)
                self.assertEqual(host_token_file(shared, support), shared)
            self.assertEqual(browser_token.parent, support)
            self.assertEqual(browser_token.stat().st_mode & 0o777, 0o600)
            self.assertEqual(browser_token.read_bytes(), data)
            self.assertEqual(source.read_bytes(), data)

    async def test_pages_are_chronological_owned_text_without_other_fields(self):
        client = fixture()
        with patch("bratan_style.PAGE_SIZE", 2), patch("bratan_style.REQUEST_INTERVAL", 0):
            events = [event async for event in scan_events(Service(client), 5)]
        texts = [text for event in events for text in event.get("samples", ())]
        self.assertEqual(texts, [
            "из группы", "исходящее без from_id", "исходящее из лички", "из архива", "раньше в группе",
        ])
        self.assertEqual(events[-1], {"kind": "done", "reason": "limit", "complete": True, "count": 5, "dialogs": 4})
        self.assertTrue(any(request.offset_id for request in client.requests))
        self.assertEqual(client.flood_sleep_threshold, 60)

    async def test_incomplete_when_exhausted_or_flooded(self):
        with patch("bratan_style.REQUEST_INTERVAL", 0):
            exhausted = [event async for event in scan_events(Service(fixture()), 10_000)]
            flooded = [event async for event in scan_events(Service(fixture(flood=True)), 10_000)]
        self.assertEqual(exhausted[-1]["reason"], "exhausted")
        self.assertEqual(exhausted[-1]["count"], 5)
        self.assertFalse(exhausted[-1]["complete"])
        self.assertEqual(flooded[-1]["reason"], "rate_limited")
        self.assertEqual(flooded[-1]["retryAfter"], 18)
        self.assertFalse(flooded[-1]["complete"])

    async def test_10000_limit_and_native_frame_budget(self):
        peer = types.PeerUser(301)
        text = "🎉" * 4096
        client = Telegram({
            301: (types.InputPeerUser(301, 1), SimpleNamespace(noforwards=False), [
                text_message(peer, number, text) for number in range(10_017, 0, -1)
            ]),
        })
        from style_host import checked_event
        from style_protocol import encode
        count = 0
        with patch("bratan_style.REQUEST_INTERVAL", 0):
            async for event in scan_events(Service(client), 10_000):
                projected, count = checked_event(event, count, 10_000)
                self.assertLess(len(encode(projected)), 1024 * 1024)
        self.assertEqual(count, 10_000)
        self.assertEqual(event["reason"], "limit")

    async def test_stalled_telegram_request_times_out(self):
        client = fixture(block=True)
        with patch("bratan_style.RPC_TIMEOUT", 0.02), patch("bratan_style.REQUEST_INTERVAL", 0):
            events = [event async for event in scan_events(Service(client), 10_000)]
        self.assertEqual(events[-1]["reason"], "timeout")
        self.assertTrue(client.stopped.is_set())
        self.assertEqual(client.flood_sleep_threshold, 60)

    async def test_private_route_and_native_disconnect(self):
        client = fixture(block=True)
        service = Service(client)
        app = FastAPI()
        with tempfile.TemporaryDirectory() as state:
            path = Path(state)
            listener = socket.socket()
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
            host_directory = path / "profile/NativeMessagingHosts"
            support_directory = path / "runtime"
            install = await asyncio.create_subprocess_exec(
                sys.executable, "-B", str(NATIVE / "install_style_host.py"),
                "--host-directory", str(host_directory), "--support-directory", str(support_directory),
                "--token-file", str(path / "token"),
                "--extension-id", EXTENSION, "--port", str(port),
                stdout=asyncio.subprocess.PIPE,
            )
            output, _ = await install.communicate()
            self.assertEqual(install.returncode, 0)
            manifest_path = Path(os.fsdecode(output).strip())
            self.assertEqual(manifest_path.parent.resolve(), host_directory.resolve())
            manifest = json.loads(manifest_path.read_text())
            self.assertTrue(Path(manifest["path"]).is_relative_to(support_directory.resolve()))
            self.assertEqual(manifest["allowed_origins"], ["chrome-extension://" + EXTENSION + "/"])
            token_path = path / "token"
            self.assertEqual(token_path.stat().st_mode & 0o777, 0o600)
            install_route(app, port=port, token_file=token_path, service=lambda: service)
            local = "http://127.0.0.1:" + str(port)
            peer = ("127.0.0.1", 9021)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=peer), base_url=local) as client_http:
                req = await client_http.post(ENDPOINT, headers={"Authorization": "Bearer " + token_path.read_text().strip()})
                self.assertEqual(req.status_code, 401)
                req = await client_http.post(ENDPOINT, headers={
                    "Origin": "https://web.telegram.org", "X-Watson-Local-Style": token_path.read_text().strip(),
                })
                self.assertEqual(req.status_code, 403)
                req = await client_http.post(ENDPOINT, headers={"Host": "localhost:" + str(port)})
                self.assertEqual(req.status_code, 403)
            remote = ("192.0.2.3", 12000)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=remote), base_url=local) as client_http:
                req = await client_http.post(ENDPOINT, headers={"X-Watson-Local-Style": token_path.read_text().strip()})
                self.assertEqual(req.status_code, 403)
            self.assertNotIn(ENDPOINT, app.openapi()["paths"])

            server = uvicorn.Server(uvicorn.Config(app, lifespan="off", access_log=False, log_level="error"))
            job = asyncio.create_task(server.serve(sockets=[listener]))
            process = None
            try:
                async with asyncio.timeout(5):
                    while not server.started:
                        await asyncio.sleep(0.01)
                denied = await asyncio.create_subprocess_exec(
                    manifest["path"], "chrome-extension://" + "b" * 32 + "/",
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                )
                self.assertEqual(await native_message(denied), {"kind": "error", "code": "protocol"})
                await denied.wait()

                async def start_host():
                    host = await asyncio.create_subprocess_exec(
                        manifest["path"], "chrome-extension://" + EXTENSION + "/",
                        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                    )
                    host.stdin.write(frame({"kind": "collectStyle", "limit": 4}))
                    await host.stdin.drain()
                    return host

                process = await start_host()
                self.assertEqual((await native_message(process))["kind"], "progress")
                await asyncio.wait_for(client.entered.wait(), timeout=5)

                second = await start_host()
                self.assertEqual(await native_message(second), {"kind": "error", "code": "busy"})
                await asyncio.wait_for(second.wait(), timeout=5)
                second.stdin.close()

                process.stdin.close()
                await asyncio.wait_for(process.wait(), timeout=5)
                await asyncio.wait_for(client.stopped.wait(), timeout=5)
                self.assertEqual(client.flood_sleep_threshold, 60)
                self.assertFalse(service._lock.locked())

                client.block = False
                process = await start_host()
                samples = []
                while True:
                    event = await native_message(process)
                    samples.extend(event.get("samples", []))
                    if event["kind"] in {"done", "error"}:
                        break
                self.assertEqual(event["kind"], "done")
                self.assertTrue(event["complete"])
                self.assertEqual(len(samples), 4)
                process.stdin.close()
                await asyncio.wait_for(process.wait(), timeout=5)
            finally:
                if process is not None and process.returncode is None:
                    process.terminate()
                    await process.wait()
                server.should_exit = True
                await job


if __name__ == "__main__":
    unittest.main()
