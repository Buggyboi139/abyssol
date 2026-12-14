// Regression alerts: each rule at its threshold and one step under it, the minimum samples, hysteresis, the version
// comparison, and the push: one message a game, told once each way, to the devices that asked, and never from the
// webhook's sale. Built on hand-written snapshots (test/diag-fixture.mjs); nothing here needs the sync's mock.
import { test, expect } from 'bun:test';
import nodeCrypto from 'node:crypto';
import { evaluate, transitions, worst, RULES } from '../server/alerts.js';
import { alertMessages, alertRounds, notifyChanges, notifyAlerts, deliver, KINDS, ALERT_STATE } from '../server/notify.js';
import { makeVapidKeys, b64u } from '../server/webpush.js';
import { TO, PREV_TO, load, graphics, funnel, groups, group, store, full, snapOf } from './diag-fixture.mjs';

const ids = (alerts) => alerts.map((a) => a.id).sort();
const one = (alerts, id) => alerts.find((a) => a.id === id);
const IOS = { live: ['ios'] };

test('load p90 fires at 1.25 times the window before and 3 seconds slower, not just under, and is critical at 1.5 times', () => {
  const prev = { load: load(PREV_TO) };                                          // first-launch p90 14 s
  const at = (p90, opts = IOS) => evaluate(snapOf({ load: load(TO, { first: { n: 120, p90 } }) }, prev), opts);
  expect(at(17.4)).toEqual([]);
  const fired = one(at(17.5), 'ios|load_first_p90');
  expect(fired).toMatchObject({ rule: 'load_first_p90', basis: 'window', severity: 'warn', platform: 'ios', focus: 'load', unit: 'secs', value: 17.5, base: 14, n: 72, base_n: 72 });
  expect(fired.title).toBe('iOS first-launch load p90 17.5 s, was 14.0 s');
  // The baseline by its own dates (the prev snapshot's window), never assumed to be the days just before.
  expect(fired.body).toBe('72 first launches in the last 14 days, 72 in the 14 days to Nov 24.');
  expect(one(at(20.9), 'ios|load_first_p90').severity).toBe('warn');
  expect(one(at(21), 'ios|load_first_p90').severity).toBe('critical');
  // Both live platforms are judged on their own rows.
  expect(ids(at(21, { live: ['ios', 'android'] }))).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
  // A short base needs the 3 seconds too: 1.25 times 8 s is 10 s, only 2 s slower.
  expect(evaluate(snapOf({ load: load(TO, { first: { n: 120, p90: 10 } }) }, { load: load(PREV_TO, { first: { n: 120, p90: 8 } }) }), IOS)).toEqual([]);
  // Repeat launches need 2 seconds and 1.25 times.
  expect(ids(evaluate(snapOf({ load: load(TO, { repeat: { n: 900, p90: 10 } }) }, prev), IOS))).toEqual(['ios|load_repeat_p90']);
});

test('no alert fires under its minimum sample, and none without a window before', () => {
  const prev = { load: load(PREV_TO) };
  // 49 first launches over both platforms is 29 on iOS, one under the 30 the rule needs.
  expect(evaluate(snapOf({ load: load(TO, { first: { n: 49, p90: 40 } }) }, prev), IOS)).toEqual([]);
  expect(ids(evaluate(snapOf({ load: load(TO, { first: { n: 50, p90: 40 } }) }, prev), IOS))).toEqual(['ios|load_first_p90']);
  expect(evaluate(snapOf({ load: load(TO, { first: { n: 500, p90: 60 } }) }), IOS)).toEqual([]);
  expect(evaluate(null, IOS)).toEqual([]);
  expect(evaluate({ sections: { load: { value: 'nonsense' } } }, IOS)).toEqual([]);
});

test('a firing rule holds between its clear and fire thresholds, and a clear one stays clear there', () => {
  const prev = { load: load(PREV_TO) }, id = 'ios|load_first_p90';
  const at = (p90, state) => evaluate(snapOf({ load: load(TO, { first: { n: 120, p90 } }) }, prev), { ...IOS, state });
  const was = one(at(18, {}), id);
  expect(was).toBeTruthy();
  expect(at(16, {})).toEqual([]);                                               // 1.14 times: in the band, not firing
  expect(one(at(16, { [id]: was }), id)).toMatchObject({ severity: 'warn', value: 16 });
  expect(one(at(15.4, { [id]: was }), id)).toMatchObject({ value: 15.4 });       // 1.1 times holds
  expect(at(15.3, { [id]: was })).toEqual([]);                                   // under 1.1 times clears
});

test('context losses in front fire at twice the rate before and 1% of launches, and quits while loading at 2%', () => {
  const prev = { load: load(PREV_TO), graphics: graphics(PREV_TO) };            // 6 in 1,020 launches
  const loss = (play) => evaluate(snapOf({ load: load(TO), graphics: graphics(TO, { play }) }, prev), IOS);
  expect(loss(9)).toEqual([]);                                                   // 11 in 1,020
  const fired = one(loss(10), 'all|context_loss_rate');                          // 12 in 1,020
  expect(fired).toMatchObject({ severity: 'critical', focus: 'gfx', platform: 'all', n: 1020, base_n: 1020, unit: 'pct' });
  expect(fired.title).toBe('Graphics lost in play or loading on 1.2% of launches, was 0.6%');
  expect(fired.body).toContain('12 losses in play or loading in 1,020 launches');
  // Background losses don't count.
  expect(evaluate(snapOf({ load: load(TO), graphics: graphics(TO, { background: 500 }) }, prev), IOS)).toEqual([]);
  const deaths = (n) => evaluate(snapOf({ load: load(TO, { deaths: { n, players: n } }) }, { load: load(PREV_TO) }), IOS);
  expect(deaths(20)).toEqual([]);
  expect(one(deaths(21), 'all|startup_death_rate')).toMatchObject({ severity: 'warn', focus: 'load' });
});

test('the first minutes fire on a step down 10 points for a form, critical at 20, and need 30 players a side', () => {
  const prev = { funnel: funnel(PREV_TO) };
  const at = (iphone) => evaluate(snapOf({ funnel: funnel(TO, groups(undefined, { iphone })) }, prev), IOS);
  expect(at([1, 0.8, 0.51, 0.4])).toEqual([]);
  const fired = one(at([1, 0.8, 0.5, 0.4]), 'ios|funnel_iphone');
  expect(fired).toMatchObject({ severity: 'warn', step: '03_Dressed', form: 'iphone', unit: 'pp', n: 90, base_n: 90 });
  expect(fired.title).toBe('iPhone: Dressed within 5 minutes 50.0%, was 60.0%');
  expect(one(at([1, 0.6, 0.6, 0.4]), 'ios|funnel_iphone').severity).toBe('critical');
  // The iPad has exactly 30; with 29 it isn't judged.
  const small = funnel(TO, [group('ios', 'ipad', '*', 29, [1, 0.2, 0.1, 0])]);
  expect(evaluate(snapOf({ funnel: small }, prev), IOS)).toEqual([]);
});

test('the newest version is judged against the one before inside the same window', () => {
  const versions = { '1.3.13': { first: { n: 40, p90: 20 } }, '1.3.12': { first: { n: 60, p90: 14 } } };
  const fired = one(evaluate(snapOf({ load: load(TO, { versions }) }), IOS), 'ios|version_load_first_p90');
  expect(fired).toMatchObject({ basis: 'version', severity: 'warn', versions: { new: '1.3.13', old: '1.3.12' }, n: 40, base_n: 60 });
  expect(fired.title).toBe('iOS first-launch load p90 20.0 s on 1.3.13, 14.0 s on 1.3.12');
  // 1.3.10 sorts after 1.3.9.
  const order = { '1.3.10': { first: { n: 40, p90: 30 } }, '1.3.9': { first: { n: 40, p90: 10 } } };
  expect(one(evaluate(snapOf({ load: load(TO, { versions: order }) }), IOS), 'ios|version_load_first_p90').versions).toEqual({ new: '1.3.10', old: '1.3.9' });
  const vf = funnel(TO, [group('ios', '*', '1.3.13', 40, [1, 0.5, 0.3, 0.1]), group('ios', '*', '1.3.12', 50, [1, 0.8, 0.6, 0.4])]);
  expect(one(evaluate(snapOf({ funnel: vf }), IOS), 'ios|version_funnel')).toMatchObject({ severity: 'critical', step: '02_Swam' });
});

test('store errors fire at twice the rate before and 5% of taps; a failure code the window before never saw fires once it has 3', () => {
  const prev = { store: store(PREV_TO) };                                        // 4 errors in 200 taps
  expect(evaluate(snapOf({ store: store(TO, { error: 9 }) }, prev), IOS)).toEqual([]);
  expect(one(evaluate(snapOf({ store: store(TO, { error: 10 }) }, prev), IOS), 'all|store_error_rate')).toMatchObject({ severity: 'critical', focus: 'store', value: 0.05 });
  const reason = (n) => evaluate(snapOf({ store: store(TO, { not_ready: [{ sku: 'pearls.pouch', why: 'network', n, players: n }] }) }, prev), IOS);
  expect(reason(2)).toEqual([]);
  const fired = one(reason(3), 'all|store_reason_new:not_ready:network');
  expect(fired).toMatchObject({ severity: 'warn', code: 'network' });
  expect(fired.title).toBe('New store not ready: network, 3 times');
  // A code the window before had isn't new; with no window before, nothing is.
  expect(evaluate(snapOf({ store: store(TO, { not_ready: [{ sku: 'x', why: 'loading', n: 9, players: 9 }] }) }, prev), IOS)).toEqual([]);
  expect(evaluate(snapOf({ store: store(TO, { not_ready: [{ sku: 'x', why: 'network', n: 9, players: 9 }] }) }), IOS)).toEqual([]);
  // "unknown" (no reason sent) is never a new code.
  expect(evaluate(snapOf({ store: store(TO, { errors: [{ sku: 'x', reason: null, platform: 'ios', n: 9, players: 9 }], not_ready: [] }) }, { store: store(PREV_TO, { errors: [], not_ready: [] }) }), IOS)).toEqual([]);
});

test('a firing alert that can\'t be judged this time holds as it was, and transitions tell each change once', () => {
  const firing = one(evaluate(snapOf({ load: load(TO, { first: { n: 120, p90: 18 } }) }, { load: load(PREV_TO) }), IOS), 'ios|load_first_p90');
  const held = evaluate(snapOf({ store: store(TO) }), { ...IOS, state: { [firing.id]: firing } });
  expect(held).toEqual([{ ...firing, held: true }]);
  expect(transitions({ [firing.id]: firing }, held)).toMatchObject({ fired: [], cleared: [], changed: false });

  const t1 = transitions({}, [firing]);
  expect(t1.fired.map((a) => a.id)).toEqual([firing.id]);
  expect(t1.next[firing.id]).toEqual(firing);
  expect(transitions(t1.next, [firing]).changed).toBe(false);
  // Warn to critical is told again; critical to warn isn't.
  expect(transitions(t1.next, [{ ...firing, severity: 'critical' }]).fired).toHaveLength(1);
  expect(transitions({ [firing.id]: { ...firing, severity: 'critical' } }, [firing]).fired).toHaveLength(0);
  const t3 = transitions(t1.next, []);
  expect(t3).toMatchObject({ fired: [], changed: true, next: {} });
  expect(t3.cleared.map((a) => a.id)).toEqual([firing.id]);
  expect(worst([firing])).toBe('warn');
  expect(worst([firing, { severity: 'critical' }])).toBe('critical');
  expect(worst([])).toBeNull();
  for (const r of Object.values(RULES)) expect(r.min).toBeGreaterThan(0);
});

test('one notification a game: up to three titles then how many more, its diagnostics link, a tag that fits, and back to normal', () => {
  const a = (i, severity = 'warn') => ({ id: `ios|r${i}`, severity, title: `Title ${i}`, body: `Body ${i}` });
  const [solo, many, back] = alertMessages([
    { slug: 'pearl-tide', game: 'Pearl Tide', fired: [a(1, 'critical')], cleared: [] },
    { slug: 'chillwater-lake', game: 'Chillwater Lake', fired: [a(1), a(2), a(3), a(4), a(5)], cleared: [a(6)] },
    { slug: 'pearl-tide', game: 'Pearl Tide', fired: [], cleared: [a(7), a(8)] },
  ]);
  expect(solo).toMatchObject({ kind: 'alerts', severity: 'critical', title: 'Pearl Tide: Title 1', body: 'Body 1', url: '/#/game/pearl-tide?focus=diagnostics', tag: 'alerts-pearl-tide' });
  expect(many.title).toBe('Chillwater Lake: 5 regressions');
  expect(many.body).toBe('Title 1 · Title 2 · Title 3 · +2 more · Back to normal: Title 6');
  expect(many.tag).toBe('alerts-chillwater-lake');
  expect(many.tag.length).toBeLessThanOrEqual(32);
  expect(back).toMatchObject({ title: 'Pearl Tide: back to normal', body: 'No longer: Title 7 · Title 8', severity: 'cleared' });
  expect(alertMessages([{ slug: 'x', game: 'X', fired: [], cleared: [] }])).toEqual([]);
  expect(KINDS.map(([id]) => id)).toContain('alerts');
});

/** A database stand-in: answers by function name, keeps every call, and keeps the facts written. */
function stubStore(answers = {}) {
  const calls = [], facts = new Map();
  return {
    calls, facts, answers,
    async rpc(fn, args) {
      calls.push([fn, args]);
      if (fn === 'dashboard_upsert_facts') { for (const f of args.p_facts) facts.set(`${f.game_slug}|${f.key}`, f.value); return args.p_facts.length; }
      // As dashboard_alerts_claim: written only over the rev it was read at.
      if (fn === 'dashboard_alerts_claim' && !answers.dashboard_alerts_claim) {
        const k = `${args.p_slug}|alerts.state`, rev = Number.isInteger(facts.get(k)?.rev) ? facts.get(k).rev : 0;
        if (rev !== args.p_rev) return false;
        facts.set(k, args.p_value); return true;
      }
      if (fn === 'dashboard_fact' && !answers.dashboard_fact) return facts.get(`${args.p_slug}|${args.p_key}`) ?? null;
      const a = answers[fn];
      if (typeof a === 'function') return a(args);
      return a ?? null;
    },
  };
}
const GAMES = [
  { slug: 'pearl-tide', display_name: 'Pearl Tide', platforms: { ios: { status: 'live' }, android: { status: 'live' } } },
  { slug: 'chillwater-lake', display_name: 'Chillwater Lake', platforms: { ios: { status: 'in_review' }, android: { status: 'in_review' } } },
];
const slow = snapOf({ ...full(TO), load: load(TO, { first: { n: 120, p90: 21 } }) }, full(PREV_TO));
const calm = snapOf(full(TO), full(PREV_TO));

test('each regression is told once when it starts and once when it ends, and only live games are read', async () => {
  let snap = slow;
  const store = stubStore({ dashboard_diagnostics: (args) => (args.p_slug === 'pearl-tide' ? snap : null) });
  const r1 = await alertRounds(store, { games: GAMES });
  expect(r1).toHaveLength(1);
  expect(r1[0]).toMatchObject({ slug: 'pearl-tide', game: 'Pearl Tide', cleared: [] });
  expect(r1[0].fired.map((a) => a.id)).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
  expect(Object.keys(store.facts.get(`pearl-tide|${ALERT_STATE}`).firing).sort()).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
  expect(store.calls.some(([fn, a]) => fn === 'dashboard_diagnostics' && a.p_slug === 'chillwater-lake')).toBe(false);

  expect(await alertRounds(store, { games: GAMES })).toEqual([]);              // the same again: nothing to tell
  snap = calm;
  const r3 = await alertRounds(store, { games: GAMES });
  expect(r3[0].fired).toEqual([]);
  expect(r3[0].cleared.map((a) => a.id).sort()).toEqual(['android|load_first_p90', 'ios|load_first_p90']);
  expect(store.facts.get(`pearl-tide|${ALERT_STATE}`).firing).toEqual({});
});

test('a game whose state can\'t be read is left out, and a database without the diagnostics changes nothing', async () => {
  const games = [GAMES[0], { ...GAMES[0], slug: 'other', display_name: 'Other' }];
  const store = stubStore({ dashboard_diagnostics: slow, dashboard_fact: (args) => { if (args.p_slug === 'pearl-tide') throw new Error('database_error'); return null; } });
  const rounds = await alertRounds(store, { games });
  expect(rounds.map((r) => r.slug)).toEqual(['other']);
  expect(store.calls.filter(([fn]) => fn === 'dashboard_alerts_claim').map(([, a]) => a.p_slug)).toEqual(['other']);

  const old = stubStore({ dashboard_diagnostics: () => { throw Object.assign(new Error('database_not_migrated'), { code: 'database_not_migrated' }); } });
  expect(await alertRounds(old, { games: GAMES })).toEqual([]);
  expect(old.calls.map(([fn]) => fn)).toEqual(['dashboard_diagnostics', 'dashboard_fact']);
  // The sync's Store throws an HttpError with the status instead.
  const sync = stubStore({ dashboard_diagnostics: () => { throw Object.assign(new Error('HTTP 404 from …/rpc/dashboard_diagnostics'), { status: 404 }); } });
  expect(await alertRounds(sync, { games: GAMES })).toEqual([]);
});

test('older databases can evaluate the same fallback snapshot and remember an alert after it fires', async () => {
  const absent = () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); };
  const store = stubStore({ dashboard_diagnostics: absent, dashboard_alerts_claim: absent });
  store.facts.set('pearl-tide|posthog.diagnostics', { snapshot: slow });
  const [round] = await alertRounds(store, { games: GAMES });
  expect(round.slug).toBe('pearl-tide');
  expect(round.fired.length).toBeGreaterThan(0);
  expect(await alertRounds(store, { games: GAMES })).toEqual([]);
  store.facts.set('pearl-tide|posthog.diagnostics', { snapshot: calm });
  const [recovery] = await alertRounds(store, { games: GAMES });
  expect(recovery.cleared.length).toBe(round.fired.length);
});

test('the webhook\'s sale never evaluates regressions; a sync does, and a failure there keeps the other messages', async () => {
  const sale = stubStore({ dashboard_push_changes: [], dashboard_diagnostics: slow });
  await notifyChanges({}, sale, { sale: { game: 'pearl-tide', product: 'pearls.pouch' }, games: GAMES });
  expect(sale.calls.map(([fn]) => fn)).toEqual(['dashboard_push_changes']);

  const after = stubStore({ dashboard_push_changes: [], dashboard_diagnostics: slow });
  const r = await notifyChanges({}, after, { games: GAMES });
  expect(after.calls.map(([fn]) => fn)).toContain('dashboard_diagnostics');
  expect(r.messages.map((m) => m.kind)).toEqual(['alerts']);

  // A state that can't be written is a round not told (nothing goes out that isn't kept as told).
  const broken = stubStore({ dashboard_push_changes: [{ game_slug: 'pearl-tide', game: 'Pearl Tide', kind: 'sync', source: 'posthog', failing: true, message: 'down' }], dashboard_diagnostics: slow });
  broken.rpc = ((rpc) => async (fn, args) => { if (fn === 'dashboard_alerts_claim') throw new Error('refused'); return rpc(fn, args); })(broken.rpc);
  const kept = await notifyChanges({}, broken, { games: GAMES });
  expect(kept.messages.map((m) => m.kind)).toEqual(['sync']);
});

test('a regression reaches the devices that asked for it, or those that asked for sync problems while no device can hold the kind; critical goes out urgent', async () => {
  const keys = await makeVapidKeys(), env = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'https://dash.test', PUSH_HOSTS: 'push.test' };
  const device = (id, kinds) => { const e = nodeCrypto.createECDH('prime256v1'); e.generateKeys(); return { endpoint: `https://push.test/${id}`, p256dh: b64u(e.getPublicKey()), auth: b64u(nodeCrypto.randomBytes(16)), kinds }; };
  // `kinds`: what dashboard_push_kinds answers; none (404) is a database from before 20261209000200_alerts.sql.
  const notMigrated = () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); };
  const send = async (subs, kinds = notMigrated) => {
    const hits = [], store = stubStore({ dashboard_push_subscriptions: subs, dashboard_push_kinds: kinds });
    const fetchImpl = async (url, opts) => { hits.push({ url: String(url), urgency: opts.headers.urgency, topic: opts.headers.topic }); return new Response('', { status: 201 }); };
    const r = await deliver(env, store, alertMessages([{ slug: 'pearl-tide', game: 'Pearl Tide', fired: [{ id: 'all|x', severity: 'critical', title: 'T', body: 'B' }], cleared: [] }]), { fetchImpl });
    return { hits, r, logged: store.calls.find(([fn]) => fn === 'dashboard_push_sent')?.[1] };
  };
  // Today: the database drops 'alerts', so the device that wants sync problems hears it.
  const today = await send([device('sync', ['sync']), device('sales', ['sales'])]);
  expect(today.hits).toEqual([{ url: 'https://push.test/sync', urgency: 'high', topic: 'alerts-pearl-tide' }]);
  expect(today.logged.p_log[0]).toMatchObject({ kind: 'alerts', sent: 1 });
  // Once the database holds 'alerts', only those that asked hear it.
  const KINDS_NOW = ['alerts', 'downloads', 'players', 'reviews', 'sales', 'sync'];
  const later = await send([device('alerts', ['alerts']), device('sync', ['sync'])], KINDS_NOW);
  expect(later.hits.map((h) => h.url)).toEqual(['https://push.test/alerts']);
  // And the last device that turned Regressions off hears nothing of them, whatever else it kept.
  const off = await send([device('sync', ['sync'])], KINDS_NOW);
  expect(off.hits).toEqual([]);
  // A database that can't say (an error that isn't a 404) is taken to hold the kind: no stand-in.
  expect((await send([device('sync', ['sync'])], () => { throw new Error('HTTP 500'); })).hits).toEqual([]);
  // A stored endpoint off the known push services is never sent to.
  const stray = await send([{ ...device('x', ['alerts']), endpoint: 'https://169.254.169.254/latest' }], KINDS_NOW);
  expect(stray.hits).toEqual([]);
  expect(stray.r).toMatchObject({ sent: 0, failed: 1 });
});

test('a step that loses every player fires, whether the snapshot lists it at 0 or leaves it out', () => {
  const prev = { funnel: funnel(PREV_TO, [group('ios', 'iphone', '*', 100, [1, 0.8])]) };   // 02_Swam: 80 of 100
  const gone = group('ios', 'iphone', '*', 100, [1]);                                          // 02_Swam missing
  const fired = one(evaluate(snapOf({ funnel: funnel(TO, [gone]) }, prev), IOS), 'ios|funnel_iphone');
  expect(fired).toMatchObject({ severity: 'critical', step: '02_Swam', value: 0, base: 0.8 });
  const zero = { ...gone, steps: [...gone.steps, { key: '02_Swam', in_first: 0, ever: 0 }] };  // as the sync writes it now
  expect(one(evaluate(snapOf({ funnel: funnel(TO, [zero]) }, prev), IOS), 'ios|funnel_iphone')).toMatchObject({ step: '02_Swam', value: 0 });
});

test('a comparison on data that is cut short or can\'t tell background losses holds instead of firing', () => {
  const prev = { load: load(PREV_TO), graphics: graphics(PREV_TO) };
  const lossy = { load: load(TO), graphics: graphics(TO, { play: 12 }) };
  expect(one(evaluate(snapOf(lossy, prev), IOS), 'all|context_loss_rate')).toMatchObject({ severity: 'critical' });
  // The lookup that splits background losses failed: an unlabelled loss after Session:Leave reads as one in play.
  expect(evaluate(snapOf({ ...lossy, graphics: graphics(TO, { play: 12, lost_split: false }) }, prev), IOS)).toEqual([]);
  // Firing already: it holds as it was, never "back to normal" on data that can't say.
  const firing = { 'all|context_loss_rate': { id: 'all|context_loss_rate', severity: 'critical', title: 'held' } };
  expect(evaluate(snapOf({ ...lossy, graphics: graphics(TO, { play: 0, lost_split: false }) }, prev), { ...IOS, state: firing })).toEqual([{ ...firing['all|context_loss_rate'], held: true }]);
  // A snapshot the sync cut short at its row limit judges nothing.
  const cut = (v) => ({ ...v, truncated: true });
  expect(evaluate(snapOf({ load: cut(load(TO, { first: { n: 120, p90: 30 } })) }, { load: load(PREV_TO) }), IOS)).toEqual([]);
  expect(evaluate(snapOf({ load: load(TO, { first: { n: 120, p90: 30 } }) }, { load: cut(load(PREV_TO)) }), IOS)).toEqual([]);
});

test('a failure code is new only against the whole list the window before had, not its top rows', () => {
  // The window before saw "network" three times, outside its ten busiest rows: its complete list has it.
  const busy = Array.from({ length: 10 }, (_, i) => ({ sku: `sku${i}`, why: 'loading', platform: 'ios', n: 20, players: 20 }));
  const before = store(PREV_TO, { not_ready: busy, reasons: [{ platform: 'all', kind: 'not_ready', code: 'loading', n: 200, players: 40 }, { platform: 'all', kind: 'not_ready', code: 'network', n: 3, players: 3 }] });
  const now = store(TO, { not_ready: [{ sku: 'pearls.pouch', why: 'network', platform: 'ios', n: 3, players: 3 }] });
  expect(evaluate(snapOf({ store: now }, { store: before }), IOS)).toEqual([]);
  // A baseline without the whole list can't say what's new: the rule holds.
  const { reasons, ...old } = before;
  expect(evaluate(snapOf({ store: now }, { store: old }), IOS)).toEqual([]);
  // One player failing on two products is one player.
  const two = store(TO, { errors: [{ sku: 'a', reason: 'E1', platform: 'ios', n: 2, players: 1 }, { sku: 'b', reason: 'E1', platform: 'ios', n: 2, players: 1 }], not_ready: [], reasons: [{ platform: 'all', kind: 'error', code: 'E1', n: 4, players: 1 }] });
  expect(one(evaluate(snapOf({ store: two }, { store: store(PREV_TO, { errors: [], not_ready: [] }) }), IOS), 'all|store_reason_new:error:E1').body).toBe('1 player in the last 14 days; none in the 14 days to Nov 24.');
});

test('the baseline is named by its own dates, and a release with no first launches yet holds the version rule', () => {
  const old = { ...load('2026-09-01'), from: '2026-08-19', to: '2026-09-01' };
  const snap = snapOf({ load: load(TO, { first: { n: 120, p90: 30 } }) }, { load: old });
  snap.prev.load.day = '2026-09-01';
  expect(one(evaluate(snap, IOS), 'ios|load_first_p90').body).toBe('72 first launches in the last 14 days, 72 in the 14 days to Sep 1.');
  // 1.3.15 has repeat launches only: the first-launch rule doesn't fall back to 1.3.14 against 1.3.13.
  const versions = { '1.3.15': { repeat: { n: 200, p90: 8 } }, '1.3.14': { first: { n: 60, p90: 30 }, repeat: { n: 200, p90: 8 } }, '1.3.13': { first: { n: 60, p90: 14 }, repeat: { n: 200, p90: 8 } } };
  const alerts = evaluate(snapOf({ load: load(TO, { versions }) }), IOS);
  expect(one(alerts, 'ios|version_load_first_p90')).toBeUndefined();
});

test('a severity that eases is kept, so going back to critical is told; a partial recovery is not "back to normal"', () => {
  const a = (severity) => ({ id: 'ios|load_first_p90', severity, title: `p90 ${severity}` });
  const t1 = transitions({}, [a('critical')]);
  const t2 = transitions(t1.next, [a('warn')]);
  expect(t2).toMatchObject({ fired: [], cleared: [], changed: true });
  expect(t2.next['ios|load_first_p90'].severity).toBe('warn');
  expect(transitions(t2.next, [a('critical')]).fired).toHaveLength(1);
  // The rule as evaluated: base 14 s, then 23, 18 and 23 s.
  const prev = { load: load(PREV_TO) }, at = (p90, state) => evaluate(snapOf({ load: load(TO, { first: { n: 120, p90 } }) }, prev), { ...IOS, state });
  let state = {};
  const told = [];
  for (const p90 of [23, 18, 23]) { const t = transitions(state, at(p90, state)); told.push(t.fired.map((x) => x.severity)); state = t.next; }
  expect(told).toEqual([['critical'], [], ['critical']]);

  const [partial, done] = alertMessages([
    { slug: 'pearl-tide', game: 'Pearl Tide', fired: [], cleared: [{ id: 'x', title: 'X' }], still: 1 },
    { slug: 'pearl-tide', game: 'Pearl Tide', fired: [], cleared: [{ id: 'x', title: 'X' }], still: 0 },
  ]);
  expect(partial.title).toBe('Pearl Tide: a regression cleared, 1 still open');
  expect(done.title).toBe('Pearl Tide: back to normal');
});

test('two rounds at once tell a change once, and a round no device took is told again on the next', async () => {
  const keys = await makeVapidKeys(), env = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'https://dash.test', PUSH_HOSTS: 'push.test' };
  const e = nodeCrypto.createECDH('prime256v1'); e.generateKeys();
  const phone = { endpoint: 'https://push.test/phone', p256dh: b64u(e.getPublicKey()), auth: b64u(nodeCrypto.randomBytes(16)), kinds: ['alerts'] };
  const store = stubStore({ dashboard_diagnostics: slow, dashboard_push_subscriptions: [phone], dashboard_push_kinds: ['alerts', 'sync'] });
  let status = 201;
  const hits = [], fetchImpl = async (url) => { hits.push(String(url)); return new Response('', { status }); };
  const T = Date.parse('2026-12-08T20:00:00Z');

  // Two runs (the hourly and the daily workflow) at once: one claims the round, the other finds it claimed.
  const both = await Promise.all([notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T }), notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T })]);
  expect(both.map((r) => r.messages.length).sort()).toEqual([0, 1]);
  expect(hits).toHaveLength(1);
  expect(store.facts.get(`pearl-tide|${ALERT_STATE}`).pending).toEqual([]);

  // The push service is down when the regression clears: the round waits in the state and goes on the next run.
  store.answers.dashboard_diagnostics = calm; status = 503;
  const down = await notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T + 15 * 60000 });
  expect(down).toMatchObject({ sent: 0, failed: 1 });
  expect(store.facts.get(`pearl-tide|${ALERT_STATE}`).pending).toMatchObject([{ tries: 1, lease: null }]);
  status = 201;
  const back = await notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T + 30 * 60000 });
  expect(back.messages.map((m) => m.title)).toEqual(['Pearl Tide: back to normal']);
  expect(back.sent).toBe(1);
  expect(store.facts.get(`pearl-tide|${ALERT_STATE}`).pending).toEqual([]);
  // Nothing more to tell.
  expect((await notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T + 45 * 60000 })).messages).toEqual([]);

  // One that never gets through is dropped after its retries, not kept forever.
  store.answers.dashboard_diagnostics = slow; status = 503;
  for (let i = 0; i < 8; i++) await notifyAlerts(env, store, { fetchImpl, games: GAMES, now: T + (4 + i) * 15 * 60000 });
  expect(store.facts.get(`pearl-tide|${ALERT_STATE}`).pending).toEqual([]);
});
