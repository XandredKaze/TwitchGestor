import { test } from 'node:test';
import assert from 'node:assert/strict';
import { YouTubeApi } from '../src/youtubeApi.js';
import { ChatModerator } from '../src/core/moderation.js';

function fakeGoogle() {
  const calls = [];
  let polls = 0;
  const fetchFn = async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body instanceof URLSearchParams ? Object.fromEntries(opts.body) : opts.body ? JSON.parse(opts.body) : null;
    calls.push([opts.method ?? 'GET', u.replace(/^https:\/\/[^/]+/, ''), body]);
    const json = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (u.endsWith('/device/code')) return json(200, { device_code: 'D', user_code: 'ABC-DEF', verification_url: 'https://www.google.com/device', interval: 0, expires_in: 1800 });
    if (u.endsWith('/token')) {
      if (body.grant_type === 'refresh_token') return json(200, { access_token: 'AT2', expires_in: 3600 });
      polls += 1;
      return polls < 2 ? json(428, { error: 'authorization_pending' }) : json(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 });
    }
    if (u.includes('/channels?')) return json(200, { items: [{ snippet: { title: 'Xandred' } }] });
    if (u.includes('/videos?')) return json(200, { items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT' } }] });
    if (u.includes('/liveChat/messages?part=snippet&maxResults')) return json(200, { items: [{ id: 'API1', snippet: { authorChannelId: 'UCx', displayMessage: 'brutta parola' } }] });
    if (u.includes('/liveChat/messages') && opts.method === 'DELETE') return { ok: true, status: 204, json: async () => ({}) };
    if (u.includes('/liveChat/messages')) return json(200, { id: 'M' });
    if (u.includes('/liveChat/bans') && opts.method === 'POST') return json(200, { id: 'BAN1' });
    if (u.includes('/liveChat/bans')) return { ok: true, status: 204, json: async () => ({}) };
    throw new Error(`inatteso ${u}`);
  };
  return { calls, fetchFn };
}

test('YouTube livello 2: accesso con codice, poi scrive, cancella, timeout, ban e lo toglie', async () => {
  const { calls, fetchFn } = fakeGoogle();
  let saved = null;
  const api = new YouTubeApi({ store: { load: () => saved, save: (d) => { saved = JSON.parse(JSON.stringify(d)); } }, fetchFn });
  await assert.rejects(api.startDevice(), /ID client/);
  api.setClient('cid.apps.googleusercontent.com', 'sec');
  const st = await api.startDevice();
  assert.deepEqual([st.state, st.code], ['pending', 'ABC-DEF']);
  for (let i = 0; i < 120 && api.deviceStatus().state === 'pending'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(api.deviceStatus().state, 'done');
  assert.ok(api.connected);
  assert.equal(saved.account, 'Xandred');
  assert.equal(saved.tokens.refresh_token, 'RT');

  await assert.rejects(api.send('ciao'), /non sei in live/);
  api.videoId = 'abcdefghijk';
  await api.send('x'.repeat(250));
  const sent = calls.find((c) => c[1].startsWith('/youtube/v3/liveChat/messages?part=snippet') && c[0] === 'POST');
  assert.equal(sent[2].snippet.liveChatId, 'CHAT');
  assert.equal(sent[2].snippet.textMessageDetails.messageText.length, 200);
  await api.remove({ channelId: 'UCx', text: 'brutta  parola' });
  assert.ok(calls.some((c) => c[0] === 'DELETE' && c[1].includes('id=API1')));
  await api.timeout('UCx', 600);
  assert.equal(calls.at(-1)[2].snippet.type, 'temporary');
  await api.unban('UCx');
  assert.ok(calls.at(-1)[1].includes('id=BAN1'));
  await assert.rejects(api.unban('UCy'), /YouTube Studio/);
  api.logout();
  assert.equal(api.connected, false);
});

test('parole bannate su YouTube: azione con l\'id del canale, voce del registro "youtube"', async () => {
  const done = [];
  const m = new ChatModerator({
    getConfig: () => ({ enabled: true, words: [{ text: 'spam', action: 'timeout', duration: 60 }] }),
    act: { timeout: async (id, s) => done.push([id, s]) },
    log: { warn() {} },
  });
  const r = await m.handle({ id: 'yt-1', text: 'compra spam', platform: 'youtube', user: { id: 'UCx', login: 'tizio', name: 'Tizio' }, badges: [] });
  assert.deepEqual(done, [['UCx', 60]]);
  assert.equal(r.record.platform, 'youtube');
  const mod = await m.handle({ id: 'yt-2', text: 'spam', platform: 'youtube', user: { id: 'UCm', login: 'mod', name: 'Mod' }, badges: [{ set_id: 'moderator' }] });
  assert.equal(mod, null, 'i moderatori di YouTube sono esenti');
});
