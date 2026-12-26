import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { addSoldItems, evaluate, newEvaluation, type Deps } from '../deal/evaluate.js';
import { ListingInput, SeenCard, SoldItem, type Evaluation } from '../deal/types.js';
import type { ModelClient } from '../extractor/client/types.js';

/**
 * The local half of the extension. It holds the Claude sign-in, which a browser
 * extension cannot, and keeps results on this computer.
 *
 * Every request must carry the X-Deal-Checker header. A web page cannot send a
 * custom header across origins without a preflight, and preflights are refused,
 * so other sites cannot use this server or spend the user's Claude quota.
 */

const VERSION = 1;
const MAX_BODY = 1_000_000;
const MAX_CARDS = 5_000;
const CACHE_MS = 12 * 60 * 60_000;
const MAX_RUNNING = 3;

const StartBody = z.object({ listing: ListingInput, force: z.boolean().default(false) });
const SoldBody = z.object({ items: z.array(SoldItem).max(300) });
const SeenBody = z.object({ cards: z.array(SeenCard).max(500) });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AppOptions {
  client: ModelClient;
  dataDir: string;
  loadImages: Deps['loadImages'];
}

export function createApp(opts: AppOptions): http.Server {
  const evaluations = new Map<string, Evaluation>();
  const latest = new Map<string, string>();
  const evalDir = path.join(opts.dataDir, 'evaluations');
  const seenFile = path.join(opts.dataDir, 'seen-listings.json');
  let seen: Map<string, SeenCard> | null = null;

  async function loadSeen(): Promise<Map<string, SeenCard>> {
    if (!seen) {
      let cards: SeenCard[] = [];
      try {
        cards = SeenCard.array().parse(JSON.parse(await fs.readFile(seenFile, 'utf8')));
      } catch {
        // First run, or an unreadable file: start empty.
      }
      seen ??= new Map(cards.map((c) => [c.id, c]));
    }
    return seen;
  }

  async function save(e: Evaluation): Promise<void> {
    await fs.mkdir(evalDir, { recursive: true });
    await fs.writeFile(path.join(evalDir, `${e.id}.json`), JSON.stringify(e, null, 2), 'utf8');
  }

  function find(id: string): Evaluation {
    const e = evaluations.get(id);
    if (!e) throw new HttpError(404, 'That check is no longer available. Run it again.');
    return e;
  }

  function start(body: z.infer<typeof StartBody>): Evaluation {
    const { listing, force } = body;
    // Same listing, same price, same words: the answer has not changed.
    const key = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          listing.marketplace, listing.listingId, listing.title,
          listing.description, listing.priceUsd, listing.shippingUsd,
        ]),
      )
      .digest('hex');
    const prior = evaluations.get(latest.get(key) ?? '');
    if (prior?.status === 'running') return prior;
    if (!force && prior?.status === 'done' && Date.now() - Date.parse(prior.startedAt) < CACHE_MS) {
      return prior;
    }
    if ([...evaluations.values()].filter((e) => e.status === 'running').length >= MAX_RUNNING) {
      throw new HttpError(429, 'A few checks are already running. Try again when one finishes.');
    }

    const e = newEvaluation(crypto.randomUUID(), listing);
    evaluations.set(e.id, e);
    latest.set(key, e.id);
    console.log(`checking "${listing.title}"`);
    void evaluate(e, {
      client: opts.client,
      loadImages: opts.loadImages,
      seenCards: async () => [...(await loadSeen()).values()],
    })
      .then(async () => {
        console.log(
          e.verdict
            ? `  ${e.verdict.headline} (${Math.round(e.verdict.confidence * 100)}% confident), ${e.prices.length} prices`
            : `  failed: ${e.error}`,
        );
        await save(e);
      })
      .catch((err: unknown) => console.error('could not save the result:', err));
    return e;
  }

  async function route(req: http.IncomingMessage): Promise<unknown> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const at = `${req.method} ${url.pathname}`;
    if (at === 'GET /api/health') return { ok: true, version: VERSION, backend: opts.client.backend };
    if (at === 'POST /api/evaluations') return start(StartBody.parse(await readJson(req)));

    if (at === 'POST /api/seen') {
      const { cards } = SeenBody.parse(await readJson(req));
      const all = await loadSeen();
      for (const c of cards) {
        all.delete(c.id); // Re-adding moves it to the newest end.
        all.set(c.id, c);
      }
      for (const id of all.keys()) {
        if (all.size <= MAX_CARDS) break;
        all.delete(id);
      }
      await fs.mkdir(opts.dataDir, { recursive: true });
      await fs.writeFile(seenFile, JSON.stringify([...all.values()]), 'utf8');
      return { total: all.size };
    }

    const m = /^\/api\/evaluations\/([\w-]+)(\/sold)?$/.exec(url.pathname);
    if (m && req.method === 'GET' && !m[2]) return find(m[1]!);
    if (m && req.method === 'POST' && m[2]) {
      const e = find(m[1]!);
      if (e.status !== 'done') throw new HttpError(409, 'Wait for the check to finish first.');
      const { items } = SoldBody.parse(await readJson(req));
      const matched = await addSoldItems(e, items, opts.client);
      await save(e);
      return { matched, evaluation: e };
    }
    throw new HttpError(404, 'Not found');
  }

  return http.createServer((req, res) => {
    const reply = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    // The Host check stops a hostile domain that has been pointed at 127.0.0.1.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if ((host !== '127.0.0.1' && host !== 'localhost') || !req.headers['x-deal-checker']) {
      reply(403, { error: 'This server only talks to the Deal Checker extension.' });
      return;
    }
    route(req).then(
      (body) => reply(200, body),
      (err: unknown) => {
        if (err instanceof HttpError) return reply(err.status, { error: err.message });
        if (err instanceof z.ZodError || err instanceof SyntaxError) {
          console.error('bad request:', err.message);
          return reply(400, { error: 'The listing could not be read properly.' });
        }
        console.error(err);
        return reply(500, { error: (err as Error).message });
      },
    );
  });
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'That listing is too large.');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
