import test from 'node:test';
import assert from 'node:assert/strict';
import { DiscordAlerts } from '../server/discord.js';
import { Store } from '../server/store.js';
import { LogStore } from '../shared/log-store.js';
import { Security } from '../edge/security.js';
import { Monitor } from '../shared/monitor.js';

const botToken = 'test_token_'.repeat(6), recipientId = '710044411035254864', channelId = '123456789012345678';
function fixture(t, request = async () => new Response(null, { status: 204 })) {
  const store = new Store(':memory:'), archive = new LogStore(':memory:');
  let now = Date.now();
  const calls = [], world = { up: true, health: { crowdsec: { available: true, error: null }, logError: null, backends: {} },
    routes: [], certificates: [], free: 100 * 1024 ** 3 };
  const discord = new DiscordAlerts({ store, archive, now: () => now, routes: () => world.routes, origin: 'https://proxy.example.net',
    certificates: async () => world.certificates, disk: async () => world.free,
    edge: async () => { if (!world.up) throw Error('down'); return { available: true, health: world.health }; },
    request: async (...args) => {
      calls.push(args);
      return args[0].endsWith('/users/@me/channels') ? Response.json({ id: channelId }) : request(...args);
    },
  });
  t.after(() => { archive.close(); store.close(); });
  const tick = async (minutes = 0, instance = discord) => {
    // Observe every minute, as sustained failures must be watched continuously.
    for (let i = 0; i <= minutes; i++) { if (i) now += 60000; await instance.checkEdge(); await instance.tick(); }
  };
  return { store, archive, discord, world, tick, calls, advance: (ms) => { now += ms; }, now: () => now,
    messages: () => calls.filter(([url]) => url.endsWith('/messages')).map(([, options]) => JSON.parse(options.body)),
    alert: (event = 'auth.recovery') => ({ type: 'alert', service: 'management', event, severity: 'warning', time: new Date(now).toISOString() }) };
}
const enable = (f) => f.discord.save({ enabled: true, botToken, recipientId });

test('DM settings validate credentials and recipient; legacy webhooks stay disabled', async (t) => {
  const f = fixture(t);
  f.store.set('discord', { enabled: true, webhookURL: 'https://discord.com/api/webhooks/old' });
  assert.equal(f.discord.status().enabled, false);
  assert.equal(f.discord.status().configured, false);
  await f.discord.tick();
  assert.equal(f.calls.length, 0);
  for (const settings of [{ enabled: true }, { enabled: true, botToken: 'bad token' },
    { enabled: true, botToken, recipientId: '../other' }, { enabled: true, webhookURL: 'old' }])
    await assert.rejects(f.discord.save(settings));
  await enable(f);
  assert(!JSON.stringify(f.store.get('discord')).includes('webhook'));
});

test('settings redact credentials, skip history and send a mention-free test DM with bot authentication', async (t) => {
  const f = fixture(t);
  f.archive.append(f.alert());
  const status = await enable(f);
  assert(!JSON.stringify(status).includes(botToken));
  assert.equal(status.configured, true);
  assert.equal(status.botToken, '•'.repeat(botToken.length));
  await f.discord.save({ enabled: true, botToken: status.botToken, recipientId });
  assert.equal(f.store.get('discord').botToken, botToken);
  await f.discord.tick();
  assert.equal(f.calls.length, 0);
  await f.discord.test();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0][0], 'https://discord.com/api/v10/users/@me/channels');
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { recipient_id: recipientId });
  assert.equal(f.calls[1][0], `https://discord.com/api/v10/channels/${channelId}/messages`);
  for (const [, options] of f.calls) {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, `Bot ${botToken}`);
    assert(!options.body.includes(botToken));
  }
  assert.deepEqual(f.messages()[0].allowed_mentions, { parse: [] });
  assert.equal(f.messages()[0].content, 'Proxy: Discord DMs connected. You will only be messaged when something needs attention.');
  assert.equal(f.messages()[0].embeds, undefined);
  assert(!JSON.stringify(f.messages()).includes('<@'));
  await f.discord.save({ enabled: false });
  assert.equal(f.discord.status().configured, true);
  f.discord.remove();
  assert.equal(f.discord.status().configured, false);
});

test('CrowdSec blips stay quiet; a sustained outage pings once across restarts and then recovers', async (t) => {
  const f = fixture(t);
  await enable(f);
  const down = () => { f.world.health.crowdsec = { available: false, error: 'CrowdSec is unavailable' }; };
  const up = () => { f.world.health.crowdsec = { available: true, error: null }; };
  for (let i = 0; i < 20; i++) { down(); await f.tick(3); up(); await f.tick(1); }
  assert.equal(f.messages().length, 0);
  down(); await f.tick(12);
  assert.equal(f.messages().length, 1);
  assert.match(f.messages()[0].content, /CrowdSec is down\*\*\nSince .*\nImpact: .*\nDo: .*\nhttps:\/\/proxy.example.net\/security/);
  const restarted = new DiscordAlerts(f.discord);
  await f.tick(60, restarted);
  assert.equal(f.messages().length, 1);
  assert.equal(restarted.status().active[0].title, 'CrowdSec is down');
  up(); await f.tick(2, restarted);
  assert.equal(f.messages().length, 1);
  await f.tick(5, restarted);
  assert.match(f.messages()[1].content, /Recovered: CrowdSec is down/);
  assert.deepEqual(restarted.status().active, []);
});

test('edge outages hold other conditions and unwatched time does not count', async (t) => {
  const f = fixture(t);
  await enable(f);
  f.world.health.crowdsec.available = false;
  await f.tick(5);
  f.advance(3600000);
  await f.tick(5);
  assert.equal(f.messages().length, 0);
  f.world.up = false;
  await f.tick(8);
  assert.equal(f.messages().length, 1);
  assert.match(f.messages()[0].content, /Edge is down/);
  assert.doesNotMatch(f.messages()[0].content, /CrowdSec/);
});

test('services, certificates, disk and logs ping only when sustained and actionable', async (t) => {
  const f = fixture(t);
  await enable(f);
  f.world.routes = [{ id: 'a', name: 'Photos' }, { id: 'b', name: 'Never worked' }];
  f.world.health.backends = { a: true, b: false };
  await f.tick();
  f.world.health.backends = { a: false, b: false };
  f.world.certificates = [{ name: 'fine.example', expires: new Date(f.now() + 40 * 86400000).toISOString() },
    { name: 'old.example', expires: new Date(f.now() + 5 * 86400000).toISOString() }];
  f.world.free = 1024 ** 3;
  f.world.health.logError = 'Log persistence failed';
  await f.tick(65);
  const sent = f.messages().map((m) => m.content).join('\n');
  for (const expected of [/Photos is unreachable/, /old\.example is not renewing/, /disk is almost full/, /Logs are not being saved/])
    assert.match(sent, expected);
  assert.doesNotMatch(sent, /Never worked|fine\.example/);
  const count = f.messages().length;
  f.world.routes = [];
  await f.tick(10);
  assert.equal(f.messages().length, count);
});

test('account events and update failures are sent; scanners and repeated failures are not', async (t) => {
  const f = fixture(t);
  await enable(f);
  const operation = (event) => f.archive.append({ type: 'operation', service: 'management', event, time: new Date(f.now()).toISOString() });
  const monitor = new Monitor({ archive: f.archive });
  for (const event of ['auth.recovery', 'auth.device.completed', 'auth.passkey.removed']) monitor.audit({ event, status: 200 });
  for (let i = 0; i < 30; i++) monitor.audit({ event: 'auth.login.completed', status: 401 });
  f.archive.append(f.alert('Catch-all scanning'));
  operation('deployment.update_failed');
  await f.tick();
  const { content } = f.messages()[0];
  for (const expected of [/Recovery code used/, /New passkey device/, /Passkey removed/, /Security update failed/]) assert.match(content, expected);
  assert.doesNotMatch(content, /scanning|failed authentication/i);
  operation('deployment.update_failed');
  await f.tick(3);
  assert.equal(f.messages().length, 1);
  operation('deployment.update_succeeded');
  await f.tick(2);
  assert.match(f.messages()[1].content, /Recovered: Security update failed/);
});

test('rate limits keep the message queued, honor retry-after and report sanitized failures', async (t) => {
  let fail = true;
  const f = fixture(t, async () => fail ? new Response(botToken, { status: 429, headers: { 'retry-after': '120' } }) : new Response(null, { status: 204 }));
  await enable(f);
  f.archive.append(f.alert());
  await assert.rejects(f.discord.tick(), /HTTP 429/);
  assert(!JSON.stringify(f.discord.status()).includes(botToken));
  f.advance(60000); fail = false;
  await f.discord.tick();
  assert.equal(f.messages().length, 1);
  f.advance(60001);
  await f.discord.tick();
  assert.equal(f.messages().length, 2);
  assert.equal(f.discord.status().error, null);
});

test('network errors and malformed DM channels are sanitized', async (t) => {
  const f = fixture(t);
  await enable(f);
  f.discord.request = async () => { throw new Error(botToken); };
  await assert.rejects(f.discord.test(), /DM delivery failed/);
  assert(!JSON.stringify(f.discord.status()).includes(botToken));
  f.advance(60000);
  f.discord.request = async () => Response.json({ id: '../bad-channel' });
  await assert.rejects(f.discord.test(), /DM delivery failed/);
  assert.equal(f.discord.channel, null);
});
test('controller records sustained edge outages and recovery once, even with Discord disabled', async (t) => {
  const f = fixture(t);
  let available = false;
  f.discord.edge = async () => { if (!available) throw new Error('socket missing'); return { available: true, events: [] }; };
  await f.discord.checkEdge();
  f.advance(20000);
  await f.discord.checkEdge();
  assert.equal(f.archive.alertsAfter(0).length, 0);
  f.advance(10000);
  await f.discord.checkEdge();
  await new DiscordAlerts(f.discord).checkEdge();
  assert.deepEqual(f.archive.alertsAfter(0).map((e) => e.event), ['Edge is unavailable']);
  assert.equal(f.messages().length, 0);
  // Delivery works without the edge socket, once the outage has lasted long enough.
  f.store.set('discord', { enabled: true, botToken, recipientId });
  await f.tick(6);
  assert.match(f.messages()[0].content, /Edge is down/);
  available = true;
  await f.tick(6);
  assert.match(f.messages()[1].content, /Recovered: Edge is down/);
  assert.deepEqual(f.archive.alertsAfter(0).map((e) => e.event),
    ['Edge is unavailable', 'Edge connection recovered']);
});

test('short edge interruptions do not produce outage alerts', async (t) => {
  const f = fixture(t);
  f.discord.edge = async () => { throw new Error('restarting'); };
  await f.discord.checkEdge();
  f.advance(20000);
  f.discord.edge = async () => ({ available: true });
  await f.discord.checkEdge();
  assert.equal(f.archive.alertsAfter(0).length, 0);
});

test('turning off a route check ends its alert without a recovery message', async (t) => {
  const f = fixture(t);
  await enable(f);
  f.world.routes = [{ id: 'bot', name: 'Bot', published: true }];
  f.world.health.backends = { bot: true };
  await f.tick();
  f.world.health.backends = { bot: false };
  await f.tick(15);
  assert.equal(f.messages().length, 1);
  assert.equal(f.discord.status().active.length, 1);
  f.store.set('unchecked', ['bot']);
  assert.equal(f.discord.status().active.length, 0);
  await f.tick(20);
  f.world.health.backends = { bot: true };
  await f.tick(20);
  assert.equal(f.messages().length, 1);
});
