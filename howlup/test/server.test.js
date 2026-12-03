import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'howlup-'));
Object.assign(process.env, { HOWLUP_NO_TWITCH: '1', HOWLUP_TEST: '1', HOWLUP_DATA: dir, HOWLUP_PORT: '0', DASHBOARD_TOKEN: 'pw', HOST: '127.0.0.1' });
let base;
let srv;
before(async () => {
  const mod = await import('../src/index.js');
  srv = mod.server;
  base = `http://127.0.0.1:${await mod.ready}`;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const h = { 'x-howlup': '1', 'x-dashboard-token': 'pw', 'Content-Type': 'application/json' };

test('serve la password; le modifiche vogliono l\'intestazione di Howl-UP', async () => {
  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { 'x-dashboard-token': 'no' } })).status, 401);
  const noHeader = await fetch(`${base}/api/tasks`, { method: 'PUT', headers: { 'x-dashboard-token': 'pw' }, body: '{}' });
  assert.equal(noHeader.status, 403);
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/core/agenda.js`)).status, 200);
  assert.equal((await fetch(`${base}/core/..%2F..%2F..%2Fpackage.json`)).status, 404);
});

test('impegni, cose da fare e calendario', async () => {
  const r = await (await fetch(`${base}/api/events`, { method: 'PUT', headers: h, body: JSON.stringify({ event: { title: 'Live', category: 'live', date: '2026-10-20', time: '21:00', repeat: { freq: 'weekly', days: [2] } } }) })).json();
  assert.equal(r.event.title, 'Live');
  const one = await fetch(`${base}/api/events/${r.event.id}/occurrence`, { method: 'POST', headers: h, body: JSON.stringify({ day: '2026-10-27', event: { time: '22:00' } }) });
  assert.equal(one.status, 200);
  await fetch(`${base}/api/tasks`, { method: 'PUT', headers: h, body: JSON.stringify({ task: { title: 'Grafica', due: '2026-10-20' } }) });
  const st = await (await fetch(`${base}/api/state`, { headers: h })).json();
  assert.equal(st.events.length, 2);
  assert.equal(st.tasks.length, 1);
  const same = await (await fetch(`${base}/api/state?rev=${st.rev}`, { headers: h })).json();
  assert.equal(same.unchanged, true);
  const ics = await (await fetch(`${base}${st.calendarPath}`)).text();
  assert.match(ics, /RRULE:FREQ=WEEKLY/);
  assert.equal((await fetch(`${base}/calendar/sbagliato.ics`)).status, 404);
  assert.ok(fs.existsSync(path.join(dir, 'agenda.json')));
  const del = await fetch(`${base}/api/events/${r.event.id}`, { method: 'DELETE', headers: h });
  assert.equal(del.status, 200);
});

test('la prova delle notifiche dice com\'è andata su ogni canale', async () => {
  const none = await (await fetch(`${base}/api/notify/test`, { method: 'POST', headers: h })).json();
  assert.deepEqual(none.last.results, {});
  const { settings } = await (await fetch(`${base}/api/notify`, { headers: h })).json();
  settings.channels.ntfy = { ...settings.channels.ntfy, enabled: true, server: 'http://127.0.0.1:1' };
  await fetch(`${base}/api/notify`, { method: 'PUT', headers: h, body: JSON.stringify({ settings }) });
  const bad = await (await fetch(`${base}/api/notify/test`, { method: 'POST', headers: h })).json();
  assert.match(bad.last.results.ntfy, /non raggiunge http:\/\/127\.0\.0\.1:1/);
  const view = await (await fetch(`${base}/api/notify`, { headers: h })).json();
  assert.equal(view.last.results.ntfy, bad.last.results.ntfy);
});

test('storia per Instagram: la pagina la manda, Instagram la scarica da un indirizzo casuale', async () => {
  const draft = (await (await fetch(`${base}/api/announce/create`, { method: 'POST', headers: h, body: JSON.stringify({ live: { id: 'x', start: '2099-01-01T21:00', title: 'Prova' } }) })).json()).draft;
  const bad = await fetch(`${base}/api/announce/${draft.id}/image`, { method: 'POST', headers: h, body: JSON.stringify({ image: 'data:image/png;base64,AAAA' }) });
  assert.equal(bad.status, 400);
  const r = await (await fetch(`${base}/api/announce/${draft.id}/image`, { method: 'POST', headers: h, body: JSON.stringify({ image: 'data:image/jpeg;base64,/9j/AA==' }) })).json();
  assert.match(r.draft.igImage, /^[a-f0-9]{32}\.jpg$/);
  const img = await fetch(`${base}/ig/${r.draft.igImage}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${base}/ig/${'0'.repeat(32)}.jpg`)).status, 404);
  assert.equal((await (await fetch(`${base}/api/announce`, { headers: h })).json()).instagramReady, false);
  // musica del canale per le storie video
  assert.equal((await fetch(`${base}/api/announce/music`, { method: 'POST', headers: h, body: JSON.stringify({ audio: 'data:text/plain;base64,AA==' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/announce/music`, { method: 'POST', headers: h, body: JSON.stringify({ audio: 'data:audio/mpeg;base64,SUQz' }) })).status, 200);
  assert.ok((await (await fetch(`${base}/api/announce`, { headers: h })).json()).music > 0);
  assert.equal((await fetch(`${base}/api/announce/music`, { headers: h })).headers.get('content-type'), 'audio/mpeg');
  await fetch(`${base}/api/announce/music`, { method: 'DELETE', headers: h });
  assert.equal((await (await fetch(`${base}/api/announce`, { headers: h })).json()).music, 0);
});

test('app Android: resta collegata con la chiave e riceve le notifiche da confermare', async () => {
  const view = await (await fetch(`${base}/api/notify`, { headers: h })).json();
  assert.equal((await fetch(`${base}/notify/stream?k=sbagliata`)).status, 403);
  const settings = { ...view.settings, channels: { ...view.settings.channels, ntfy: { ...view.settings.channels.ntfy, enabled: false }, app: { enabled: true } } };
  await fetch(`${base}/api/notify`, { method: 'PUT', headers: h, body: JSON.stringify({ settings }) });
  const ctl = new AbortController();
  const res = await fetch(`${base}/notify/stream?k=${view.appKey}`, { signal: ctl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  const nextEvent = async () => {
    for (;;) {
      const i = buf.indexOf('\n\n');
      if (i >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); if (ev.startsWith('data: ')) return JSON.parse(ev.slice(6)); continue; }
      buf += (await reader.read()).value;
    }
  };
  await nextEvent(); // l'elenco al collegamento
  const sent = await (await fetch(`${base}/api/notify/test`, { method: 'POST', headers: h })).json();
  assert.equal(sent.last.results.app, 'ok');
  const { pending } = await nextEvent();
  const p = pending.find((x) => x.title.startsWith('🧪 Prova'));
  assert.equal(p.count, 1);
  assert.equal((await fetch(`${base}/ack/${p.id}?k=${view.appKey}`, { method: 'POST' })).status, 200);
  assert.ok(!(await nextEvent()).pending.some((x) => x.id === p.id));
  ctl.abort();
});

test('app Android: l\'impronta dell\'APK è quella del file che si scarica', async () => {
  const hash = await (await fetch(`${base}/app/HowlUP.apk.sha256`)).text();
  assert.match(hash, /^[a-f0-9]{64}$/);
  const apk = Buffer.from(await (await fetch(`${base}/app/HowlUP.apk`)).arrayBuffer());
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(apk).digest('hex'), hash);
});
