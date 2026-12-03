import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishInstagramStory } from '../src/channels.js';
import { cleanAnnounceSettings } from '../src/core/announce.js';

test('Instagram è spento finché non lo accendi', () => {
  assert.equal(cleanAnnounceSettings({}).instagram, false);
  assert.equal(cleanAnnounceSettings({ instagram: 'si' }).instagram, false);
  assert.equal(cleanAnnounceSettings({ instagram: true }).instagram, true);
});

test('storia su Instagram: crea, aspetta che sia pronta, pubblica', async () => {
  const calls = [];
  let checks = 0;
  const fetchFn = async (url, opts) => {
    calls.push(`${opts.method} ${url.replace('https://graph.facebook.com/v23.0/', '')} ${opts.body ?? ''}`);
    const body = url.includes('/media_publish') ? { id: 'post1' } : url.endsWith('/media') ? { id: 'c1' } : { status_code: ++checks < 2 ? 'IN_PROGRESS' : 'FINISHED' };
    return { ok: true, json: async () => body };
  };
  await publishInstagramStory({ token: 't', userId: '42' }, { image: 'https://x.test/ig/a.jpg' }, { fetchFn, wait: async () => {} });
  assert.deepEqual(calls, [
    'POST 42/media media_type=STORIES&image_url=https%3A%2F%2Fx.test%2Fig%2Fa.jpg',
    'GET c1?fields=status_code ',
    'GET c1?fields=status_code ',
    'POST 42/media_publish creation_id=c1',
  ]);
  // con la musica: video
  calls.length = 0;
  checks = 0;
  await publishInstagramStory({ token: 't', userId: '42' }, { video: 'https://x.test/ig/a.mp4' }, { fetchFn, wait: async () => {} });
  assert.equal(calls[0], 'POST 42/media media_type=STORIES&video_url=https%3A%2F%2Fx.test%2Fig%2Fa.mp4');
  await assert.rejects(publishInstagramStory({}, { image: 'u' }), /non collegato/);
  const bad = async () => ({ ok: false, json: async () => ({ error: { message: 'Invalid OAuth access token' } }) });
  await assert.rejects(publishInstagramStory({ token: 't', userId: '42' }, { image: 'u' }, { fetchFn: bad }), /Instagram: Invalid OAuth/);
});
