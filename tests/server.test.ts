import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildArgs, parseStream } from '../src/extractor/client/isolatedCliClient.js';
import type { ModelClient } from '../src/extractor/client/types.js';
import { createApp } from '../src/server/app.js';
import { isAllowedImageUrl } from '../src/server/images.js';

let server: http.Server;
let base: string;
let dir: string;
let calls = 0;
const client: ModelClient = {
  backend: 'cli',
  run: async () => {
    calls++;
    throw new Error('Not signed in');
  },
};
const headers = { 'x-deal-checker': '1', 'content-type': 'application/json' };
const listing = {
  sourceUrl: 'https://www.facebook.com/marketplace/item/1',
  marketplace: 'facebook',
  listingId: '1',
  title: 'Bike',
  description: '',
  priceUsd: 50,
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deal-'));
  server = createApp({ client, dataDir: dir, loadImages: async () => [] });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('local server', () => {
  it('refuses requests a web page could make', async () => {
    const plain = await fetch(`${base}/api/evaluations`, { method: 'POST', body: '{}' });
    expect(plain.status).toBe(403);
    const preflight = await fetch(`${base}/api/evaluations`, { method: 'OPTIONS' });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(calls).toBe(0);
  });

  it('refuses a hostile domain pointed at this machine', async () => {
    const status = await new Promise((resolve) => {
      http.get(`${base}/api/health`, { headers: { ...headers, host: 'evil.example' } }, (r) => {
        r.resume();
        resolve(r.statusCode);
      });
    });
    expect(status).toBe(403);
  });

  it('runs a check and reports what went wrong', async () => {
    const res = await fetch(`${base}/api/evaluations`, { method: 'POST', headers, body: JSON.stringify({ listing }) });
    const { id } = (await res.json()) as { id: string };
    await expect
      .poll(async () => (await (await fetch(`${base}/api/evaluations/${id}`, { headers })).json()) as unknown)
      .toMatchObject({ status: 'error', error: 'Not signed in' });
  });

  it('rejects a malformed listing', async () => {
    const res = await fetch(`${base}/api/evaluations`, { method: 'POST', headers, body: '{"listing":{}}' });
    expect(res.status).toBe(400);
  });

  it('remembers nearby listings once each', async () => {
    const card = { id: '9', title: 'Bike', priceUsd: 80, originalPriceUsd: null, location: null, sourceUrl: listing.sourceUrl };
    const post = () => fetch(`${base}/api/seen`, { method: 'POST', headers, body: JSON.stringify({ cards: [card] }) });
    await post();
    expect(await (await post()).json()).toEqual({ total: 1 });
  });
});

describe('photo loading', () => {
  it('only fetches from the supported photo hosts', () => {
    expect(isAllowedImageUrl('https://scontent-iad3-1.xx.fbcdn.net/v/a.jpg')).toBe(true);
    expect(isAllowedImageUrl('https://i.ebayimg.com/images/g/x/s-l1600.jpg')).toBe(true);
    expect(isAllowedImageUrl('http://127.0.0.1/a.jpg')).toBe(false);
    expect(isAllowedImageUrl('https://fbcdn.net.evil.example/a.jpg')).toBe(false);
  });
});

describe('Claude Code client', () => {
  const req = { stage: 's', model: 'm', system: 'sys', prompt: 'p' };
  const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('gives the model no tools unless the step searches the web', () => {
    expect(value(buildArgs(req), '--tools')).toBe('');
    expect(buildArgs(req)).not.toContain('--allowed-tools');
    expect(value(buildArgs({ ...req, allowWebSearch: true }), '--tools')).toBe('WebSearch,WebFetch');
  });

  it('collects web results and the final answer from the event stream', () => {
    const out = [
      '{"type":"system"}',
      '{"type":"user","message":{"content":[{"type":"tool_result","content":"https://a.example $5"}]}}',
      'not json',
      '{"type":"result","is_error":false,"result":"","structured_output":{"a":1},"total_cost_usd":0.1}',
    ].join('\n');
    expect(parseStream(out)).toMatchObject({ isError: false, structured: { a: 1 }, webText: 'https://a.example $5' });
    expect(parseStream('')).toBeNull();
  });
});
