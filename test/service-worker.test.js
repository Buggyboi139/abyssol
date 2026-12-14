import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://dash.test';

function worker({ clients = [], saved = true, device = { kinds: ['sales'] } } = {}) {
  const events = {}, shown = [], opened = [], requests = [];
  const self = {
    location: { origin }, addEventListener: (name, handler) => { events[name] = handler; },
    registration: { showNotification: (title, options) => shown.push({ title, options }) },
    clients: { matchAll: async () => clients, openWindow: async url => opened.push(url) },
  };
  const fetch = async (url, options = {}) => {
    requests.push([options.method || 'GET', options.body ? JSON.parse(options.body) : url]);
    return { ok: options.method !== 'POST' || saved, json: async () => ({ device }) };
  };
  runInNewContext(code, { self, URL, fetch });
  const fire = (name, args) => new Promise((resolve, reject) => events[name]({ ...args, waitUntil: p => Promise.resolve(p).then(resolve, reject) }));
  return { fire, shown, opened, requests };
}

test('a notification lands on the requested dashboard page in an existing window or a new one', async () => {
  const url = '/#/game/pearl-tide?focus=diagnostics';
  const targets = [], c = { url: origin, focus: () => targets.push('focus'), navigate: u => { targets.push(u); return c; } };
  const tab = worker({ clients: [c] });
  await tab.fire('push', { data: { json: () => ({ url, title: 'Alert' }) } });
  const notice = tab.shown[0].options;
  expect(notice.data.url).toBe(url);
  await tab.fire('notificationclick', { notification: { close() {}, data: notice.data } });
  expect(targets).toEqual([origin + url, 'focus']);
  expect(tab.opened).toEqual([]);
  const fresh = worker({ clients: [{ ...c, navigate: async () => null }] });
  await fresh.fire('notificationclick', { notification: { close() {}, data: notice.data } });
  expect(fresh.opened).toEqual([origin + url]);
});

test('missing or external push targets return to the dashboard and plain text is accepted', async () => {
  const w = worker();
  for (const body of [null, { url: '//other.test/dashboard' }, { url: 'https://other.test' }]) {
    await w.fire('push', { data: { json: () => body } });
    expect(w.shown.at(-1).options.data.url).toBe('/');
  }
  await w.fire('push', { data: { json: () => { throw Error(); }, text: () => 'Plain text' } });
  expect(w.shown.at(-1).options.body).toBe('Plain text');
});

test('renewals preserve chosen notifications and only retire a replaced endpoint after a successful save', async () => {
  const rotate = async (options, next = 'new') => {
    const w = worker(options);
    const sub = name => ({ endpoint: origin + '/' + name, toJSON: () => ({ endpoint: origin + '/' + name }) });
    await w.fire('pushsubscriptionchange', { oldSubscription: sub('old'), newSubscription: sub(next) });
    return w.requests;
  };
  const success = await rotate({});
  expect(success.map(r => r[0])).toEqual(['GET', 'POST', 'DELETE']);
  expect(success[1][1].kinds).toEqual(['sales']);
  expect((await rotate({ saved: false })).length).toBe(2);
  expect((await rotate({}, 'old')).length).toBe(2);
  expect((await rotate({ device: null })).length).toBe(1);
});
