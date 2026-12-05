import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { digest, tokenPattern } from './config.mjs';
import { AppError } from './errors.mjs';

export const relayIdentityPath = '/private/state/identity';
export const relayRegistrationPath = '/api/v1/internal/relay';
export const relayChallenge = /^[\w-]{32}$/u;
const tunnelOrigin = /^https:\/\/[a-z\d][a-z\d-]{0,62}\.tunnelmole\.net$/u;
const refreshInterval = 5_000;

export function relayProof(hash, origin, challenge) {
  return createHmac('sha256', hash).update(JSON.stringify(['watson-relay-v1', origin, challenge])).digest('hex');
}

function sameDigest(actual, expected) {
  return typeof actual === 'string' && /^[a-f\d]{64}$/u.test(actual) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function createRelayLocation({ key, fallback, read, write, request = fetch, now = Date.now }) {
  if (!tunnelOrigin.test(fallback) || !tokenPattern.test(key ?? '') || key.length < 32) {
    throw new Error('Relay discovery requires a configured tunnel and state bridge key');
  }
  const hash = digest(key);
  let origin = fallback;
  let refreshAfter = 0;
  let refresh;
  let generation = 0;

  function authorize(header) {
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!tokenPattern.test(token) || !sameDigest(digest(token), hash)) {
      throw new AppError(401, 'access_key', 'Требуется ключ релея.');
    }
  }

  async function current() {
    if (now() < refreshAfter) return origin;
    if (!refresh) {
      const expected = generation;
      refresh = Promise.resolve().then(read).then((value) => {
        if (generation === expected && typeof value === 'string' && tunnelOrigin.test(value)) origin = value;
      }).catch(() => {
        console.warn(JSON.stringify({ event: 'relay_location_unavailable' }));
      }).finally(() => {
        refreshAfter = now() + refreshInterval;
        refresh = undefined;
      });
    }
    await refresh;
    return origin;
  }

  async function publish(data) {
    const candidate = data?.origin;
    if (typeof candidate !== 'string' || !tunnelOrigin.test(candidate)) {
      throw new AppError(400, 'relay_origin', 'Укажите HTTPS-адрес релея Watson.ai.');
    }
    const challenge = randomBytes(24).toString('base64url');
    let verified = false;
    try {
      const response = await request(candidate + relayIdentityPath + '?challenge=' + challenge,
        { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4_000) });
      if (response.ok) verified = sameDigest((await response.json())?.proof, relayProof(hash, candidate, challenge));
      else await response.body?.cancel();
    } catch { /* The relay may have disconnected during registration. */ }
    if (!verified) throw new AppError(502, 'relay_identity', 'Релей не подтвердил свой адрес.');
    await write(candidate);
    generation++;
    origin = candidate;
    refreshAfter = now() + refreshInterval;
  }

  return { authorize, current, publish };
}
