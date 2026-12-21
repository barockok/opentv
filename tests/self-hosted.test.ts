import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  assertServeSafety, fillSegments, listenHost, mcpTokenFromFile, proxiedOrigins, pruneEmptyImageInputs, snapH3Frames,
} from '../server/self-hosted.ts';

test('listenHost defaults to loopback and reads OPENTV_LISTEN_HOST', () => {
  assert.equal(listenHost({}), '127.0.0.1');
  assert.equal(listenHost({ OPENTV_LISTEN_HOST: ' 0.0.0.0 ' }), '0.0.0.0');
});

test('mcpTokenFromFile reads a token file and refuses empty or short ones', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-token-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(mcpTokenFromFile({}), undefined);
  const good = path.join(dir, 'good');
  await writeFile(good, 'a'.repeat(48) + '\n');
  assert.equal(mcpTokenFromFile({ OPENTV_MCP_TOKEN_FILE: good }), 'a'.repeat(48));
  const short = path.join(dir, 'short');
  await writeFile(short, 'abc');
  assert.throws(() => mcpTokenFromFile({ OPENTV_MCP_TOKEN_FILE: short }), /at least 32/);
  assert.throws(() => mcpTokenFromFile({ OPENTV_MCP_TOKEN_FILE: path.join(dir, 'missing') }), /OPENTV_MCP_TOKEN_FILE/);
});

test('assertServeSafety refuses a non-loopback listener without an MCP token', () => {
  assert.doesNotThrow(() => assertServeSafety('127.0.0.1', undefined));
  assert.doesNotThrow(() => assertServeSafety('localhost', undefined));
  assert.doesNotThrow(() => assertServeSafety('0.0.0.0', 'x'.repeat(48)));
  assert.throws(() => assertServeSafety('0.0.0.0', undefined), /OPENTV_MCP_TOKEN_FILE/);
});

test('proxiedOrigins takes the http(s) origin of OPENTV_PUBLIC_ORIGIN', () => {
  assert.equal(proxiedOrigins({}), undefined);
  assert.equal(proxiedOrigins({ OPENTV_PUBLIC_ORIGIN: 'not a url' }), undefined);
  assert.deepEqual(proxiedOrigins({ OPENTV_PUBLIC_ORIGIN: 'https://opentv.example.dev/' }), ['https://opentv.example.dev']);
});

test('snapH3Frames rounds up to the 17k+5 grid, at least 22', () => {
  assert.equal(snapH3Frames(120), 124);
  assert.equal(snapH3Frames(124), 124);
  assert.equal(snapH3Frames(125), 141);
  assert.equal(snapH3Frames(1), 22);
  assert.equal(snapH3Frames(360), 362);
});

test('fillSegments splits SEGMENT n: markers into SEGMENT_n_PROMPT values', () => {
  assert.equal(fillSegments('one plain prompt'), undefined);
  const prompt = 'Style: ink.\nSEGMENT 1: she wakes up\nSEGMENT 2: she climbs the stairs\nsecond line\nSEGMENT 3: she sees the sea';
  assert.deepEqual(fillSegments(prompt), {
    SEGMENT_1_PROMPT: 'Style: ink.\nshe wakes up',
    SEGMENT_2_PROMPT: 'Style: ink.\nshe climbs the stairs\nsecond line',
    SEGMENT_3_PROMPT: 'Style: ink.\nshe sees the sea',
  });
  assert.equal(fillSegments('SEGMENT 1: a\nSEGMENT 3: c'), undefined, 'gaps are refused');
});

test('pruneEmptyImageInputs drops LoadImage nodes without a file and the inputs that use them', () => {
  const wf = {
    '6': { class_type: 'LoadImage', inputs: { image: '' } },
    '7': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: 'p', 'ref_images.ref_image_0': ['6', 0] } },
    '8': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
  };
  assert.deepEqual(pruneEmptyImageInputs(wf), {
    '7': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: 'p' } },
    '8': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
  });
});

test('selfHosted reads OPENTV_SELF_HOSTED=1 only', async () => {
  const { selfHosted } = await import('../server/self-hosted.ts');
  assert.equal(selfHosted({}), false);
  assert.equal(selfHosted({ OPENTV_SELF_HOSTED: '0' }), false);
  assert.equal(selfHosted({ OPENTV_SELF_HOSTED: '1' }), true);
});

test('selfHostedProviders keeps only the host-configured providers', async () => {
  const { selfHostedProviders } = await import('../server/self-hosted.ts');
  const list = ['opendesign-account', 'atlascloud', 'fal', 'wavespeed', 'openrouter', 'openai', 'local-minimax-h3', 'openai-compatible']
    .map(id => ({ id }));
  assert.deepEqual(selfHostedProviders(list, {}).map(p => p.id), list.map(p => p.id));
  assert.deepEqual(selfHostedProviders(list, { OPENTV_SELF_HOSTED: '1' }).map(p => p.id), ['local-minimax-h3', 'openai-compatible']);
});

test('canvasLabel is English when self-hosted, upstream Chinese otherwise', async () => {
  const { canvasLabel } = await import('../server/self-hosted.ts');
  assert.equal(canvasLabel(1, {}), '画布 1');
  assert.equal(canvasLabel(2, { OPENTV_SELF_HOSTED: '1' }), 'Canvas 2');
});

test('OPENTV_PROVIDERS picks the offered providers when self-hosted', async () => {
  const { selfHostedProviders } = await import('../server/self-hosted.ts');
  const list = ['opendesign-account', 'atlascloud', 'fal', 'local-minimax-h3', 'openai-compatible'].map(id => ({ id }));
  const env = { OPENTV_SELF_HOSTED: '1', OPENTV_PROVIDERS: ' local-minimax-h3 , opendesign-account ' };
  assert.deepEqual(selfHostedProviders(list, env).map(p => p.id), ['opendesign-account', 'local-minimax-h3']);
});

test('remote H3: status, note and model labels only when self-hosted with OPENTV_LOCAL_H3_URL', async () => {
  const { remoteH3Status, remoteH3Model } = await import('../server/self-hosted.ts');
  assert.equal(remoteH3Status({ OPENTV_LOCAL_H3_URL: 'http://x' }), undefined);
  const env = { OPENTV_SELF_HOSTED: '1', OPENTV_LOCAL_H3_URL: 'http://172.24.0.1:8189', OPENTV_REMOTE_H3_GPU: 'Modal H100, Asia' };
  const s = remoteH3Status(env)!;
  assert.equal(s.ready, true);
  assert.equal(s.mode, 'remote-comfyui');
  assert.match(s.note, /not on this machine/);
  assert.equal(s.gpu, 'Modal H100, Asia');
  const m = remoteH3Model({ id: 'x', displayName: 'MiniMax H3 · Local Free (FL2VA)', description: 'Locally hosted MiniMax H3. $0 cloud cost.', priceLabel: 'Local · Free' }, env);
  assert.equal(m.priceLabel, 'Self-hosted GPU');
  assert.doesNotMatch(m.displayName!, /Free/);
  assert.doesNotMatch(m.description!, /\$0/);
});

test('snapCanvas rounds image sizes to the H3-Image 32-pixel grid, at least 256', async () => {
  const { snapCanvas } = await import('../server/self-hosted.ts');
  assert.equal(snapCanvas(1080), 1088);
  assert.equal(snapCanvas(1024), 1024);
  assert.equal(snapCanvas(1), 256);
});
