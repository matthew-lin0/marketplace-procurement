import spawn from 'cross-spawn';
import os from 'node:os';
import type { ModelClient, ModelRequest, ModelResponse } from './types.js';
import { ModelCallError } from './types.js';
import { toWireSchema } from './jsonSchema.js';

/**
 * Runs the signed-in `claude` CLI on text written by strangers.
 *
 * `CliClient` is for the eval, where a person picked every listing. The deal
 * checker reads whatever listing is on screen, so a seller could try to write
 * instructions into a description. This client leaves nothing worth hijacking:
 * no file or shell tools, no MCP servers, none of the user's settings or
 * CLAUDE.md, and an empty working directory. Photos travel inside the message
 * instead of through the Read tool, which also saves several turns.
 */

export interface StreamResult {
  isError: boolean;
  resultText: string;
  structured: unknown;
  webText: string;
  costUsd: number;
  usage: Record<string, number | undefined>;
}

/** Collapses the CLI's line-delimited events into the parts we need. */
export function parseStream(stdout: string): StreamResult | null {
  const web: string[] = [];
  let final: Record<string, unknown> | null = null;

  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event.type === 'result') final = event;
    if (event.type === 'user') {
      const content = (event.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content as { type?: string; content?: unknown }[]) {
        if (block.type !== 'tool_result') continue;
        web.push(typeof block.content === 'string' ? block.content : JSON.stringify(block.content));
      }
    }
  }

  if (!final) return null;
  return {
    isError: final.is_error === true,
    resultText: typeof final.result === 'string' ? final.result : '',
    structured: final.structured_output,
    webText: web.join('\n'),
    costUsd: typeof final.total_cost_usd === 'number' ? final.total_cost_usd : 0,
    usage: (final.usage ?? {}) as Record<string, number | undefined>,
  };
}

export class IsolatedCliClient implements ModelClient {
  readonly backend = 'cli' as const;

  constructor(private readonly opts: { timeoutMs?: number; command?: string } = {}) {}

  async run<T>(req: ModelRequest): Promise<ModelResponse<T>> {
    const started = Date.now();
    const content: unknown[] = (req.images ?? []).map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
    }));
    content.push({ type: 'text', text: req.prompt });
    const stdin = `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;

    const { stdout, stderr } = await this.exec(buildArgs(req), stdin, req.stage);
    const res = parseStream(stdout);
    if (!res) {
      throw new ModelCallError(
        `Claude Code returned nothing usable. ${stderr.trim().slice(0, 300)}`.trim(),
        req.stage,
        true,
      );
    }
    if (res.isError) {
      throw new ModelCallError(
        res.resultText.slice(0, 300) || 'Claude Code reported an error.',
        req.stage,
        /429|5\d\d|overload/i.test(res.resultText),
      );
    }

    const usage = {
      stage: req.stage,
      model: req.model,
      inputTokens: res.usage.input_tokens ?? 0,
      outputTokens: res.usage.output_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      cacheCreationTokens: res.usage.cache_creation_input_tokens ?? 0,
      rawCostUsd: res.costUsd,
      wallClockMs: Date.now() - started,
    };
    if (!req.schema) return { parsed: null, text: res.resultText, usage, webText: res.webText };

    let candidate = res.structured;
    if (candidate === undefined) {
      try {
        candidate = JSON.parse(res.resultText);
      } catch {
        candidate = undefined;
      }
    }
    const validated = req.schema.safeParse(candidate);
    if (!validated.success) {
      throw new ModelCallError('Claude returned an answer in the wrong shape.', req.stage, true);
    }
    return { parsed: validated.data as T, text: res.resultText, usage, webText: res.webText };
  }

  private exec(
    args: string[],
    stdin: string,
    stage: string,
  ): Promise<{ stdout: string; stderr: string }> {
    const timeoutMs = this.opts.timeoutMs ?? 5 * 60_000;
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.command ?? 'claude', args, {
        cwd: os.tmpdir(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new ModelCallError('Claude took too long to answer.', stage, true));
      }, timeoutMs);

      child.stdout!.on('data', (d: Buffer) => out.push(d));
      child.stderr!.on('data', (d: Buffer) => err.push(d));
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          new ModelCallError(
            e.code === 'ENOENT'
              ? 'Claude Code is not installed on this computer, or `claude` is not on the PATH.'
              : `Could not start Claude Code: ${e.message}`,
            stage,
            false,
          ),
        );
      });
      child.on('close', () => {
        clearTimeout(timer);
        // The result event explains a failure better than the exit code does.
        resolve({
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        });
      });
      // A CLI that exits early closes the pipe; `close` reports the reason.
      child.stdin!.on('error', () => {});
      child.stdin!.end(stdin);
    });
  }
}

export function buildArgs(req: ModelRequest): string[] {
  const tools = req.allowWebSearch ? 'WebSearch,WebFetch' : '';
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', req.model,
    '--system-prompt', req.system,
    '--tools', tools,
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence',
  ];
  if (tools) args.push('--allowed-tools', tools);
  if (req.effort) args.push('--effort', req.effort);
  if (req.schema) args.push('--json-schema', JSON.stringify(toWireSchema(req.schema)));
  return args;
}
