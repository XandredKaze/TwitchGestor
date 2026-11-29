/**
 * Chat di YouTube (solo lettura, senza account né chiavi): come la finestra "chat" di YouTube.
 * Dal nome del canale (@nome, link del canale o della live) trova la live in corso, apre la sua chat
 * e la legge ogni pochi secondi. Messaggi → chat di OBS; Super Chat e nuovi membri → alert.
 * Se non sei in live (o la live finisce) ricontrolla ogni 2 minuti.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createLogger } from './logger.js';

const log = createLogger('youtube');
const YT = 'https://www.youtube.com';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  'Accept-Language': 'it-IT,it;q=0.9,en;q=0.6',
  Cookie: 'CONSENT=YES+1; SOCS=CAI', // niente pagina dei cookie (Europa)
};

/** Dal testo scritto dall'utente: { video } se è il link di una live, altrimenti { channel } (percorso del canale). */
export function parseTarget(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let m = /(?:v=|youtu\.be\/|\/live\/|\/shorts\/)([\w-]{11})/.exec(s);
  if (m) return { video: m[1] };
  m = /youtube\.com\/((?:@[^/?#]+)|(?:channel\/UC[\w-]+)|(?:c\/[^/?#]+)|(?:user\/[^/?#]+))/.exec(s);
  if (m) return { channel: m[1] };
  if (/^UC[\w-]{20,}$/.test(s)) return { channel: `channel/${s}` };
  return { channel: `@${s.replace(/^@/, '')}` };
}

/** La pagina "/live" del canale: l'id della live in corso, o null se non è in live. */
export function liveIdFromPage(html) {
  const canon = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(html);
  if (!canon) return null;
  // la pagina /live mostra anche una live programmata o appena finita: deve essere in corso
  if (/"isLiveNow":\s*true/.test(html) || /"isLive":\s*true/.test(html)) return canon[1];
  return null;
}

/** La pagina della chat: chiave e versione del sito, e il punto da cui leggere i messaggi nuovi. */
export function parseChatPage(html) {
  const apiKey = /"INNERTUBE_API_KEY":"([^"]+)"/.exec(html)?.[1];
  const clientVersion = /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(html)?.[1] ?? /"clientVersion":"([^"]+)"/.exec(html)?.[1];
  const continuation = /"continuation":"([^"]+)"/.exec(html)?.[1];
  return apiKey && continuation ? { apiKey, clientVersion: clientVersion ?? '2.20250101.00.00', continuation } : null;
}

const text = (t) => (t?.simpleText ?? (t?.runs ?? []).map((r) => r.text ?? r.emoji?.shortcuts?.[0] ?? '').join('')) || '';

/** Testo del messaggio a pezzi: testo, emoji normali (come testo) e quelle del canale (immagini). */
export function fragmentsOf(runs = []) {
  return runs.map((r) => {
    if (r.text !== undefined) return { type: 'text', text: r.text };
    const e = r.emoji;
    if (!e) return { type: 'text', text: '' };
    const url = e.image?.thumbnails?.at(-1)?.url;
    if (e.isCustomEmoji && url?.startsWith('https://')) return { type: 'emote', text: e.shortcuts?.[0] ?? '', url };
    return { type: 'text', text: e.emojiId ?? e.shortcuts?.[0] ?? '' };
  });
}

/** "€5,00" / "5,00 €" / "$10.00" → { amount: 5, currency: 'EUR' } */
export function moneyOf(s) {
  const t = String(s ?? '');
  const sym = { 'CA$': 'CAD', A$: 'AUD', R$: 'BRL', 'MX$': 'MXN', '€': 'EUR', '£': 'GBP', '¥': 'JPY', CHF: 'CHF', $: 'USD' }; // i più lunghi prima
  let currency = '';
  for (const [k, v] of Object.entries(sym)) if (t.includes(k)) { currency = v; break; }
  if (!currency) currency = /[A-Z]{3}/.exec(t)?.[0] ?? '';
  const num = /(\d[\d.,\s]*)/.exec(t)?.[1]?.replace(/\s/g, '') ?? '0';
  // "1.234,56" (europeo) o "1,234.56" (inglese)
  const last = Math.max(num.lastIndexOf(','), num.lastIndexOf('.'));
  const dec = last >= 0 && num.length - last - 1 <= 2 ? num[last] : '';
  const amount = Number(dec ? num.slice(0, last).replace(/[.,]/g, '') + '.' + num.slice(last + 1) : num.replace(/[.,]/g, ''));
  return { amount: Number.isFinite(amount) ? amount : 0, currency };
}

function badgesOf(item) {
  const out = [];
  for (const b of item.authorBadges ?? []) {
    const r = b.liveChatAuthorBadgeRenderer ?? {};
    const icon = r.icon?.iconType;
    if (icon === 'OWNER') out.push({ set: 'broadcaster', id: '1' });
    else if (icon === 'MODERATOR') out.push({ set: 'moderator', id: '1' });
    else if (icon === 'VERIFIED') out.push({ set: 'partner', id: '1' });
    else if (r.customThumbnail) out.push({ set: 'subscriber', id: '0' });
  }
  return out;
}

function chatMessage(item, extra = {}) {
  const fragments = fragmentsOf(item.message?.runs);
  const name = text(item.authorName).replace(/^@/, '') || 'YouTube';
  return {
    id: `yt-${item.id ?? randomUUID()}`,
    userId: `yt:${item.authorExternalChannelId ?? name}`,
    login: name.toLowerCase(),
    name,
    color: '',
    badges: badgesOf(item),
    fragments: fragments.length ? fragments : [{ type: 'text', text: '' }],
    text: fragments.map((f) => f.text).join(''),
    platform: 'youtube',
    highlighted: false,
    bot: false,
    at: Date.now(),
    ...extra,
  };
}

const notification = (type, user, extra) => ({ id: randomUUID(), type, source: 'youtube', timestamp: new Date().toISOString(), user, ...extra });
const userOf = (item) => { const name = text(item.authorName).replace(/^@/, ''); return name ? { id: item.authorExternalChannelId ?? null, login: name.toLowerCase(), name } : null; };

/** Una risposta della chat: messaggi da mostrare, alert (Super Chat, membri) e da dove continuare. */
export function parseChatResponse(json) {
  const c = json?.continuationContents?.liveChatContinuation;
  if (!c) return null;
  const messages = [];
  const events = [];
  for (const a of c.actions ?? []) {
    const item = a.addChatItemAction?.item;
    if (!item) continue;
    if (item.liveChatTextMessageRenderer) messages.push(chatMessage(item.liveChatTextMessageRenderer));
    else if (item.liveChatPaidMessageRenderer || item.liveChatPaidStickerRenderer) {
      const r = item.liveChatPaidMessageRenderer ?? item.liveChatPaidStickerRenderer;
      const { amount, currency } = moneyOf(text(r.purchaseAmountText));
      const msg = chatMessage(r, { highlighted: true });
      if (msg.text.trim()) messages.push(msg);
      events.push(notification('donation', userOf(r), { amount, currency, message: msg.text, raw: { superchat: true } }));
    } else if (item.liveChatMembershipItemRenderer) {
      const r = item.liveChatMembershipItemRenderer;
      const months = Number(/(\d+)/.exec(text(r.headerPrimaryText))?.[1]) || 0;
      events.push(notification(months > 1 ? 'resub' : 'sub', userOf(r), { tier: '1', months: months || 1, message: text(r.message), raw: { membership: true } }));
    } else if (item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer) {
      const r = item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer;
      const h = r.header?.liveChatSponsorshipsHeaderRenderer ?? {};
      const amount = Number(/(\d+)/.exec(text(h.primaryText))?.[1]) || 1;
      events.push(notification('giftsub', userOf(h), { tier: '1', amount, raw: { membership: true } }));
    }
  }
  const k = c.continuations?.[0] ?? {};
  const cont = k.invalidationContinuationData ?? k.timedContinuationData ?? k.reloadContinuationData ?? null;
  return { messages, events, next: cont ? { continuation: cont.continuation, timeoutMs: cont.timeoutMs ?? 5000 } : null };
}

export class YouTubeChat extends EventEmitter {
  #timer = null;
  #stopped = true;
  #run = 0;

  constructor({ fetchFn = fetch } = {}) {
    super();
    this.fetch = fetchFn;
    this.status = 'spento';
    this.videoId = '';
    this.error = '';
  }

  #set(status, error = '') {
    if (status === this.status && error === this.error) return;
    this.status = status;
    this.error = error;
    this.emit('status');
  }

  start(target) {
    this.stop();
    this.target = parseTarget(target);
    if (!this.target) return;
    this.#stopped = false;
    const run = ++this.#run;
    this.#find(run);
  }

  stop() {
    this.#stopped = true;
    this.#run += 1;
    clearTimeout(this.#timer);
    this.videoId = '';
    this.#set('spento');
  }

  #later(fn, ms) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(fn, ms);
    this.#timer.unref?.();
  }

  async #get(url, opts = {}) {
    const res = await this.fetch(url, { ...opts, headers: { ...HEADERS, ...(opts.headers ?? {}) }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`YouTube: ${res.status}`);
    return res;
  }

  /** Cerca la live in corso; se non c'è, riprova tra 2 minuti. */
  async #find(run) {
    if (run !== this.#run) return;
    try {
      let id = this.target.video ?? null;
      if (!id) id = liveIdFromPage(await (await this.#get(`${YT}/${this.target.channel}/live`)).text());
      if (!id) { this.#set('non in live'); this.#later(() => this.#find(run), 120000); return; }
      const page = parseChatPage(await (await this.#get(`${YT}/live_chat?is_popout=1&v=${id}`)).text());
      if (!page) { this.#set('non in live', 'La chat di questa live non è disponibile (chiusa o solo per membri)'); this.#later(() => this.#find(run), 120000); return; }
      if (run !== this.#run) return;
      this.videoId = id;
      this.page = page;
      this.#set('connesso');
      log.info(`Chat di YouTube collegata (live ${id})`);
      this.#poll(run, page.continuation, 1000);
    } catch (err) {
      this.#set('errore', err.message);
      this.#later(() => this.#find(run), 120000);
    }
  }

  #poll(run, continuation, wait) {
    this.#later(async () => {
      if (run !== this.#run) return;
      try {
        const res = await this.#get(`${YT}/youtubei/v1/live_chat/get_live_chat?key=${this.page.apiKey}&prettyPrint=false`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: this.page.clientVersion, hl: 'it' } }, continuation }),
        });
        const data = parseChatResponse(await res.json());
        if (run !== this.#run) return;
        if (!data?.next) throw new Error('la live è finita');
        for (const m of data.messages) this.emit('message', m);
        for (const n of data.events) this.emit('notification', n);
        this.#poll(run, data.next.continuation, Math.min(Math.max(data.next.timeoutMs, 1500), 10000));
      } catch (err) {
        if (run !== this.#run) return;
        log.info(`Chat di YouTube: ${err.message}, ricontrollo tra 2 minuti`);
        this.videoId = '';
        this.#set('non in live');
        this.#later(() => this.#find(run), 120000);
      }
    }, wait);
  }

  state() {
    return { status: this.status, error: this.error, videoId: this.videoId };
  }
}
