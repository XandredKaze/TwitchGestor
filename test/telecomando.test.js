import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createTelecomando } from '../src/telecomando.js';
import { toLine } from '../telecomando/pc.mjs';

test('telecomando: il telefono con la password parla al PC con la chiave; gli altri no', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telecomando-'));
  const tc = createTelecomando({ file: path.join(dir, 't.json'), isPhone: (req, url) => url.searchParams.get('token') === 'pw' });
  assert.match(tc.key(), /^[a-f0-9]{48}$/);
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => tc.upgrade(req, socket, head, new URL(req.url, 'http://x')));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `ws://127.0.0.1:${server.address().port}/telecomando/ws`;
  // i messaggi si mettono in coda appena arrivano (possono arrivare insieme all'apertura)
  const open = (q) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}?${q}`);
    ws.inbox = [];
    ws.waiting = [];
    ws.on('message', (d) => { const m = JSON.parse(d); const w = ws.waiting.shift(); if (w) w(m); else ws.inbox.push(m); });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  const next = (ws) => (ws.inbox.length ? Promise.resolve(ws.inbox.shift()) : new Promise((r) => ws.waiting.push(r)));

  await assert.rejects(open('role=phone&token=no'));
  await assert.rejects(open('role=pc&key=sbagliata'));

  const phone = await open('role=phone&token=pw');
  assert.deepEqual(await next(phone), { t: 'pc', online: false, name: '' });
  const pc = await open(`role=pc&key=${tc.key()}&name=PC-FISSO`);
  assert.deepEqual(await next(phone), { t: 'pc', online: true, name: 'PC-FISSO' });

  const got = next(pc);
  phone.send(JSON.stringify({ t: 'nope' })); // scartato
  phone.send(JSON.stringify({ t: 'move', x: 5, y: -3 }));
  assert.deepEqual(await got, { t: 'move', x: 5, y: -3 });

  // la chiave resta la stessa al riavvio
  assert.equal(createTelecomando({ file: path.join(dir, 't.json'), isPhone: () => false }).key(), tc.key());
  phone.close(); pc.close(); tc.close(); server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('telecomando sul PC: dai messaggi ai comandi per Windows', () => {
  assert.equal(toLine({ t: 'move', x: 3.4, y: -9999 }), 'M 3 -500');
  assert.equal(toLine({ t: 'click', b: 'right' }), 'B right 1\nB right 0');
  assert.equal(toLine({ t: 'button', b: 'evil', down: true }), 'B left 1');
  assert.equal(toLine({ t: 'scroll', y: -120 }), 'W -120');
  assert.equal(toLine({ t: 'text', s: 'ciao è' }), `T ${Buffer.from('ciao è').toString('base64')}`);
  assert.equal(toLine({ t: 'key', k: 'enter', mods: [] }), 'K 13');
  assert.equal(toLine({ t: 'key', k: 'tab', mods: ['alt'] }), 'K 9 18');
  assert.equal(toLine({ t: 'key', k: 'c', mods: ['ctrl', 'rm -rf'] }), 'K 67 17');
  assert.equal(toLine({ t: 'key', k: 'boh' }), null);
  assert.equal(toLine({ t: 'exec', cmd: 'x' }), null);
});
