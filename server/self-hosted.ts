// Self-hosting behind a reverse proxy (fork barockok/opentv, branch sumopod).
// Upstream OpenTV assumes a single-user loopback server: in server mode (no desktop shell) neither /api nor /mcp has a
// token, and the request guard only trusts loopback Host headers. These helpers let a container listen beyond
// loopback while keeping /mcp behind a bearer read from a file, and let the guard trust one proxied public origin.
import { readFileSync } from 'node:fs';
import { httpOrigin } from './request-guard.ts';

type Env = Record<string, string | undefined>;
type Workflow = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function listenHost(env: Env): string {
  return env.OPENTV_LISTEN_HOST?.trim() || '127.0.0.1';
}

/** The MCP bearer from OPENTV_MCP_TOKEN_FILE (a file, never the environment itself), or undefined when unset. */
export function mcpTokenFromFile(env: Env): string | undefined {
  const file = env.OPENTV_MCP_TOKEN_FILE?.trim();
  if (!file) return undefined;
  let token: string;
  try {
    token = readFileSync(file, 'utf8').trim();
  } catch (err) {
    throw new Error(`OPENTV_MCP_TOKEN_FILE ${file} cannot be read: ${(err as Error).message}`);
  }
  if (token.length < 32 || /\s/.test(token)) {
    throw new Error(`OPENTV_MCP_TOKEN_FILE ${file} must hold one token of at least 32 characters`);
  }
  return token;
}

/** A server reachable beyond loopback must protect /mcp: refuse to start otherwise. */
export function assertServeSafety(host: string, mcpToken: string | undefined): void {
  if (!LOOPBACK.has(host.toLowerCase()) && !mcpToken) {
    throw new Error(`Refusing to listen on ${host} without an MCP token: set OPENTV_MCP_TOKEN_FILE`);
  }
}

/** The origin the reverse proxy serves the editor at (OPENTV_PUBLIC_ORIGIN), for the request guard's allowlist. */
export function proxiedOrigins(env: Env): string[] | undefined {
  const raw = env.OPENTV_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
  const origin = raw ? httpOrigin(raw) : undefined;
  return origin ? [origin] : undefined;
}

/** MiniMax H3 takes 17k+5 frames (5 is too short to be useful here: at least 22). */
export function snapH3Frames(frames: number): number {
  const n = Math.max(22, Math.ceil(frames));
  return n + ((17 - ((n - 5) % 17)) % 17);
}

/**
 * "SEGMENT 1: ... SEGMENT 2: ..." in a prompt -> SEGMENT_n_PROMPT values for a long-take workflow. Text before the first
 * marker (style, characters) is repeated in every segment. Undefined when there are no markers or they skip a number.
 */
export function fillSegments(prompt: string): Record<string, string> | undefined {
  const parts = prompt.split(/^SEGMENT\s+(\d+)\s*:\s*/m);
  if (parts.length < 3) return undefined;
  const preamble = parts[0].trim();
  const out: Record<string, string> = {};
  for (let i = 1; i < parts.length; i += 2) {
    const n = Number(parts[i]);
    if (n !== (i + 1) / 2) return undefined;
    out[`SEGMENT_${n}_PROMPT`] = [preamble, parts[i + 1].trim()].filter(Boolean).join('\n');
  }
  return out;
}

/** Drop LoadImage nodes left without a file (no reference given) and every input that links to them. */
export function pruneEmptyImageInputs(workflow: Workflow): Workflow {
  const empty = new Set(Object.entries(workflow)
    .filter(([, node]) => node.class_type === 'LoadImage' && !String(node.inputs?.image ?? '').trim())
    .map(([id]) => id));
  const out: Workflow = {};
  for (const [id, node] of Object.entries(workflow)) {
    if (empty.has(id)) continue;
    const inputs = Object.fromEntries(Object.entries(node.inputs ?? {})
      .filter(([, v]) => !(Array.isArray(v) && empty.has(String(v[0])))));
    out[id] = { ...node, inputs };
  }
  return out;
}

/** OPENTV_SELF_HOSTED=1: a server for one owner behind a proxy. No local agent CLIs are discovered or spawned on the
 * server, and only the providers the host configured are offered (no paid SaaS account or key-less default). */
export function selfHosted(env: Env): boolean {
  return env.OPENTV_SELF_HOSTED?.trim() === '1';
}

const SELF_HOSTED_PROVIDERS = ['local-minimax-h3', 'openai-compatible'];

/** Providers a self-hosted server offers: OPENTV_PROVIDERS (comma-separated ids, e.g. "local-minimax-h3,opendesign-account"),
 * else only the host-configured ones. Paid accounts are offered only when the host names them. */
export function selfHostedProviders<T extends { id: string }>(list: T[], env: Env): T[] {
  if (!selfHosted(env)) return list;
  const named = env.OPENTV_PROVIDERS?.split(',').map(id => id.trim()).filter(Boolean);
  const allowed = new Set(named?.length ? named : SELF_HOSTED_PROVIDERS);
  return list.filter(p => allowed.has(p.id));
}

/** Default canvas names: upstream names them in Chinese; a self-hosted server uses English. */
export function canvasLabel(n: number, env: Env = process.env): string {
  return selfHosted(env) ? `Canvas ${n}` : `画布 ${n}`;
}
