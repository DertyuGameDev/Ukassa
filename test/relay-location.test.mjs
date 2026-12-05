import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../server/config.mjs';
import { createRelayLocation, relayIdentityPath, relayProof } from '../server/relay-location.mjs';

const key = 'fixture-relay-key-32-chars-123456789';
const fallback = 'https://previous-fixture.tunnelmole.net';
const candidate = 'https://next-fixture.tunnelmole.net';

test('only an authenticated relay with a matching challenge can publish a replacement origin', async () => {
  let stored;
  let now = 0;
  let proven = false;
  const options = { key, fallback, read: () => stored, write: (origin) => { stored = origin; }, now: () => now,
    request: async (target, options) => {
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      const url = new URL(target);
      assert.equal(url.origin, candidate);
      assert.equal(url.pathname, relayIdentityPath);
      const challenge = url.searchParams.get('challenge');
      assert.match(challenge, /^[\w-]{32}$/u);
      return Response.json({ proof: relayProof(digest(key), proven ? candidate : fallback, challenge) });
    } };
  const writer = createRelayLocation(options);
  const reader = createRelayLocation(options);
  assert.equal(await reader.current(), fallback);
  assert.throws(() => writer.authorize('Bearer ' + key + 'extra'), { status: 401 });
  assert.doesNotThrow(() => writer.authorize('Bearer ' + key));
  await assert.rejects(writer.publish({ origin: candidate + '.example' }), { status: 400 });
  await assert.rejects(writer.publish({ origin: candidate }), { status: 502 });
  assert.equal(stored, undefined);

  proven = true;
  await writer.publish({ origin: candidate });
  assert.equal(await writer.current(), candidate);
  assert.equal(await reader.current(), fallback);
  now += 5_000;
  assert.equal(await reader.current(), candidate);
});
