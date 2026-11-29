import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, liveIdFromPage, parseChatPage, parseChatResponse, moneyOf, YouTubeChat } from '../src/youtube.js';

test('YouTube: dal testo scritto al canale o alla live', () => {
  assert.deepEqual(parseTarget('@XandredKaze'), { channel: '@XandredKaze' });
  assert.deepEqual(parseTarget('XandredKaze'), { channel: '@XandredKaze' });
  assert.deepEqual(parseTarget('https://www.youtube.com/@Xandred/streams'), { channel: '@Xandred' });
  assert.deepEqual(parseTarget('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'), { channel: 'channel/UCabcdefghijklmnopqrstuv' });
  assert.deepEqual(parseTarget('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), { video: 'dQw4w9WgXcQ' });
  assert.deepEqual(parseTarget('https://youtube.com/live/dQw4w9WgXcQ?si=x'), { video: 'dQw4w9WgXcQ' });
  assert.equal(parseTarget(''), null);
  assert.equal(liveIdFromPage('<link rel="canonical" href="https://www.youtube.com/watch?v=abcdefghijk">..."isLiveNow":true'), 'abcdefghijk');
  assert.equal(liveIdFromPage('<link rel="canonical" href="https://www.youtube.com/watch?v=abcdefghijk">..."isLiveNow":false'), null);
  assert.equal(liveIdFromPage('<link rel="canonical" href="https://www.youtube.com/@x">'), null);
  assert.deepEqual(parseChatPage('ytcfg.set({"INNERTUBE_API_KEY":"KEY","INNERTUBE_CLIENT_VERSION":"2.1"}); x = {"continuation":"C1"}'), { apiKey: 'KEY', clientVersion: '2.1', continuation: 'C1' });
});

test('YouTube: importi delle Super Chat', () => {
  assert.deepEqual(moneyOf('€5,00'), { amount: 5, currency: 'EUR' });
  assert.deepEqual(moneyOf('5,50 €'), { amount: 5.5, currency: 'EUR' });
  assert.deepEqual(moneyOf('$10.00'), { amount: 10, currency: 'USD' });
  assert.deepEqual(moneyOf('CA$1,234.56'), { amount: 1234.56, currency: 'CAD' });
  assert.deepEqual(moneyOf('€1.000'), { amount: 1000, currency: 'EUR' });
});

const RESPONSE = {
  continuationContents: { liveChatContinuation: {
    continuations: [{ invalidationContinuationData: { continuation: 'C2', timeoutMs: 4000 } }],
    actions: [
      { addChatItemAction: { item: { liveChatTextMessageRenderer: { id: 'm1', authorName: { simpleText: '@Mario' }, authorExternalChannelId: 'UC1',
        authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'MODERATOR' } } }],
        message: { runs: [{ text: 'ciao ' }, { emoji: { emojiId: '😀', shortcuts: [':grin:'] } }, { emoji: { isCustomEmoji: true, shortcuts: [':lupo:'], image: { thumbnails: [{ url: 'https://yt/e.png' }] } } }] } } } } },
      { addChatItemAction: { item: { liveChatPaidMessageRenderer: { id: 'p1', authorName: { simpleText: 'Luigi' }, purchaseAmountText: { simpleText: '€5,00' }, message: { runs: [{ text: 'bella live' }] } } } } },
      { addChatItemAction: { item: { liveChatMembershipItemRenderer: { id: 's1', authorName: { simpleText: 'Peach' }, headerSubtext: { simpleText: 'Ti diamo il benvenuto' } } } } },
      { addChatItemAction: { item: { liveChatMembershipItemRenderer: { id: 's2', authorName: { simpleText: 'Toad' }, headerPrimaryText: { runs: [{ text: 'Membro da ' }, { text: '6' }, { text: ' mesi' }] } } } } },
      { markChatItemAsDeletedAction: {} },
    ],
  } },
};

test('YouTube: messaggi per la chat di OBS, Super Chat e membri come alert', () => {
  const r = parseChatResponse(RESPONSE);
  assert.deepEqual(r.next, { continuation: 'C2', timeoutMs: 4000 });
  assert.equal(r.messages.length, 2);
  const m = r.messages[0];
  assert.deepEqual([m.name, m.platform, m.text, m.badges], ['Mario', 'youtube', 'ciao 😀:lupo:', [{ set: 'moderator', id: '1' }]]);
  assert.deepEqual(m.fragments[2], { type: 'emote', text: ':lupo:', url: 'https://yt/e.png' });
  assert.equal(r.messages[1].highlighted, true);
  assert.deepEqual(r.events.map((e) => [e.type, e.source, e.user.name, e.amount ?? e.months]), [['donation', 'youtube', 'Luigi', 5], ['sub', 'youtube', 'Peach', 1], ['resub', 'youtube', 'Toad', 6]]);
  assert.equal(r.events[0].currency, 'EUR');
  assert.equal(parseChatResponse({}), null);
});

test('YouTube: trova la live del canale, legge la chat, e se non è in live ricontrolla dopo', async () => {
  const calls = [];
  const fake = async (url, opts = {}) => {
    calls.push(url);
    const body = (s) => ({ ok: true, status: 200, text: async () => s, json: async () => s });
    if (url.endsWith('/@prova/live')) return body('<link rel="canonical" href="https://www.youtube.com/watch?v=abcdefghijk"> "isLiveNow":true');
    if (url.includes('/live_chat?')) return body('"INNERTUBE_API_KEY":"K","INNERTUBE_CLIENT_VERSION":"2.1" {"continuation":"C1"}');
    if (url.includes('get_live_chat')) { assert.equal(JSON.parse(opts.body).continuation, 'C1'); return body(RESPONSE); }
    throw new Error(url);
  };
  const yt = new YouTubeChat({ fetchFn: fake });
  const got = [];
  yt.on('message', (m) => got.push(m.name));
  const alerts = [];
  yt.on('notification', (n) => alerts.push(n.type));
  yt.start('@prova');
  for (let i = 0; i < 40 && !got.length; i++) await new Promise((r) => setTimeout(r, 100));
  yt.stop();
  assert.deepEqual(got, ['Mario', 'Luigi']);
  assert.deepEqual(alerts, ['donation', 'sub', 'resub']);
  assert.equal(yt.status, 'spento');
});
