import { z } from 'zod';
import { parse, Problem } from '../shared/model.js';

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const sendInterval = MINUTE, recoverAfter = 5 * MINUTE, observationGap = 2 * MINUTE;
const certificateWarning = 14 * DAY, lowDisk = 5 * 1024 ** 3;
const staleStatus = 'Edge alerts unavailable; delivery will retry.';
const defaultRecipient = '710044411035254864';
const snowflake = /^\d{17,20}$/;
const text = (value, limit) => String(value).replace(/[\r\n\t]/g, ' ').replace(/([\\`*_~|<>\[\]])/g, '\\$1').slice(0, limit);
const when = (time) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  timeZone: 'Europe/Prague', timeZoneName: 'short' }).format(new Date(time));
const duration = (ms) => ms >= 2 * DAY ? `${Math.round(ms / DAY)} days` : ms >= 2 * HOUR ? `${Math.round(ms / HOUR)} hours`
  : `${Math.max(1, Math.round(ms / MINUTE))} min`;
// One-off events worth a message. Everything else stays in Logs.
const notices = {
  'auth.recovery': 'Recovery code used to sign in',
  'auth.device.completed': 'New passkey device added',
  'auth.registration.completed': 'New administrator passkey registered',
  'auth.passkey.removed': 'Passkey removed',
};

export const discordSettings = z.object({
  enabled: z.boolean(),
  botToken: z.string().trim().min(20).max(512).regex(/^[A-Za-z0-9._-]+$/).optional(),
  recipientId: z.string().regex(snowflake).optional(),
}).strict();

export class DiscordAlerts {
  constructor({ store, archive, edge, routes, origin, request = fetch, now = Date.now,
    certificates = async () => [], disk = async () => null, failureMode = () => 'allow' }) {
    Object.assign(this, { store, archive, edge, routes, origin, request, now, certificates, disk, failureMode });
    this.busy = false;
    this.channel = null;
  }
  config() {
    const saved = this.store.get('discord', {});
    // Legacy webhooks cannot deliver DMs; require bot setup before enabling again.
    return { enabled: Boolean(saved.enabled && saved.botToken && saved.recipientId),
      botToken: saved.botToken ?? '', recipientId: saved.recipientId ?? defaultRecipient };
  }
  status() {
    const config = this.config();
    const saved = this.store.get('discord-status', { lastSuccess: null, error: null, nextAttempt: null });
    return { enabled: config.enabled, configured: Boolean(config.botToken && config.recipientId),
      botToken: '•'.repeat(config.botToken.length), recipientId: config.recipientId,
      ...saved, error: saved.error === staleStatus ? null : saved.error,
      active: Object.entries(this.state().conditions)
        .filter(([key, c]) => c.notified && !this.unchecked().some((id) => key === `backend:${id}`))
        .map(([, c]) => c).map((c) => ({ title: c.title, since: new Date(c.since).toISOString() })) };
  }
  unchecked() {
    return this.store.get('unchecked', []);
  }
  // Turning a route's check off ends its condition silently; nothing recovered.
  forget(id) {
    const state = this.state();
    delete state.conditions[`backend:${id}`];
    this.store.set('discord-state', state);
  }
  state() {
    return this.store.get('discord-state', { cursor: null, conditions: {}, outbox: [], known: [], updateFailed: null });
  }
  // Starting over: only events from now on, and current problems are reported afresh.
  reset() {
    this.store.set('discord-state', { ...this.state(), cursor: this.archive.latestId(), conditions: {}, outbox: [] });
  }
  async save(raw) {
    if (this.busy) throw new Problem(409, 'A delivery is already in progress.');
    this.busy = true;
    try {
      const old = this.config();
      const input = parse(discordSettings, {
        ...raw, ...(raw.botToken && raw.botToken === '•'.repeat(old.botToken.length) ? { botToken: undefined } : {}),
      });
      const botToken = input.botToken ?? old.botToken, recipientId = input.recipientId ?? old.recipientId;
      if (input.enabled && !botToken) throw new Problem(400, 'Enter a Discord bot token before enabling DMs.');
      if ((!old.enabled && input.enabled) || botToken !== old.botToken || recipientId !== old.recipientId) this.reset();
      this.channel = null;
      this.store.set('discord', { enabled: input.enabled, botToken, recipientId });
      // Editing settings must not bypass a delivery or Discord rate-limit cooldown.
      this.store.set('discord-status', { ...this.statusFields(), error: null });
      return this.status();
    } finally { this.busy = false; }
  }
  remove() {
    if (this.busy) throw new Problem(409, 'A delivery is already in progress.');
    this.channel = null;
    this.store.set('discord', { enabled: false, botToken: '', recipientId: defaultRecipient });
    this.reset();
    this.store.set('discord-status', { lastSuccess: null, error: null, nextAttempt: null });
    return this.status();
  }
  async post(path, payload, read = false) {
    const response = await this.request(`https://discord.com/api/v10${path}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', authorization: `Bot ${this.config().botToken}` },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const retry = Number(response.headers.get('retry-after'));
      await response.body?.cancel();
      const delay = response.status === 429 && Number.isFinite(retry) && retry > 0 ? Math.min(retry, 86400) : 60;
      this.store.set('discord-status', { lastSuccess: this.status().lastSuccess,
        error: `Discord returned HTTP ${response.status}. Check the bot token, recipient and DM privacy settings.`,
        nextAttempt: new Date(this.now() + delay * 1000).toISOString() });
      if (response.status === 403 || response.status === 404) this.channel = null;
      throw new Problem(502, this.status().error);
    }
    if (read) return response.json();
    // Never retain or report Discord response bodies, which may echo credentials.
    await response.body?.cancel();
  }
  async send(payload) {
    if (!this.status().configured) throw new Problem(400, 'Configure a Discord bot and recipient first.');
    if (Date.parse(this.status().nextAttempt ?? '') > this.now())
      throw new Problem(429, 'Discord delivery is cooling down; try again later.');
    try {
      if (!this.channel) {
        const dm = await this.post('/users/@me/channels', { recipient_id: this.config().recipientId }, true);
        if (typeof dm.id !== 'string' || !snowflake.test(dm.id)) throw new Error('Invalid DM channel');
        this.channel = dm.id;
      }
      await this.post(`/channels/${this.channel}/messages`, { ...payload, allowed_mentions: { parse: [] } });
      this.store.set('discord-status', { lastSuccess: new Date(this.now()).toISOString(), error: null,
        nextAttempt: new Date(this.now() + sendInterval).toISOString() });
    } catch (error) {
      if (error instanceof Problem) throw error;
      this.store.set('discord-status', { lastSuccess: this.status().lastSuccess,
        error: 'Discord DM delivery failed. Check connectivity, bot token and DM privacy settings.',
        nextAttempt: new Date(this.now() + 60000).toISOString() });
      throw new Problem(502, this.status().error);
    }
  }
  message(title, lines, path) {
    return [`**Proxy: ${title}**`, ...lines.filter(Boolean),
      this.origin ? new URL(`/${path}`, this.origin).href : null].filter(Boolean).join('\n').slice(0, 2000);
  }
  // Only conditions that can be judged right now are returned. One that cannot (edge
  // health while the edge is down, say) is left as it was.
  async observe(state) {
    const found = new Map(), complete = [];
    const add = (key, failing, details = {}) => found.set(key, { failing, ...details });
    if (this.edgeUp !== undefined) add('edge', !this.edgeUp, { sustain: 5 * MINUTE, path: 'logs', title: 'Edge is down',
      impact: 'Impact: routes cannot be published or inspected, and public sites may be unreachable.',
      action: 'Do: check the edge container and proxy-handoff service on the VPS.' });
    const health = this.health;
    const unchecked = new Set(this.unchecked());
    for (const id of unchecked) delete state.conditions[`backend:${id}`];
    if (health?.crowdsec) {
      add('crowdsec', !health.crowdsec.available, { sustain: 10 * MINUTE, path: 'security', title: 'CrowdSec is down',
        impact: this.failureMode() === 'deny' ? 'Impact: protected sites are refusing requests.'
          : 'Impact: sites stay up, but requests are not checked for attacks or bans.',
        action: 'Do: run `docker logs proxy-crowdsec-1` on the VPS and restart the container.' });
      // The engine retries daily, so this long means at least two failed runs.
      if (health.crowdsec.available) add('rules', Boolean(health.crowdsec.error), { sustain: 36 * HOUR, path: 'security',
        title: 'CrowdSec rule updates are failing', impact: 'Impact: protection still runs, with old rules.',
        action: 'Do: press Update rules in Security and check `docker logs proxy-crowdsec-1`.' });
    }
    if (health?.backends) {
      const known = new Set(state.known), routes = this.routes();
      // A removed or unpublished route is dropped without a recovery message.
      complete.push('backend:');
      for (const route of routes) {
        const up = health.backends[route.id];
        if (up === undefined || unchecked.has(route.id)) continue;
        if (up) known.add(route.id);
        // Only a service that has worked can go down; one never reachable is still being set up.
        add(`backend:${route.id}`, !up && known.has(route.id), { sustain: 10 * MINUTE, path: 'logs',
          title: `${text(route.name, 40)} is unreachable`, impact: 'Impact: visitors to this service get an error page.',
          action: 'Do: check the service and its Tailscale machine, or unpublish the route.' });
      }
      // A restarted edge has not probed yet; keep conditions until it has.
      if (!Object.keys(health.backends).length && routes.some((r) => r.published)) complete.pop();
      state.known = [...known].slice(-500);
    }
    add('logs', Boolean(health?.logError || this.archive.error), { sustain: 10 * MINUTE, path: 'logs',
      title: 'Logs are not being saved', impact: 'Impact: recent traffic and audit events may be lost.',
      action: 'Do: check free disk space and permissions of the log volume.' });
    if (!health && !this.archive.error) found.delete('logs');
    const free = await this.disk().catch(() => null);
    if (free !== null) add('disk', free < lowDisk, { sustain: 30 * MINUTE, path: 'logs', title: 'VPS disk is almost full',
      impact: `Impact: ${(free / 1024 ** 3).toFixed(1)} GiB free; updates and deployments stop below 5 GiB.`,
      action: 'Do: free space on the VPS (`docker system df`).' });
    try {
      for (const cert of await this.certificates()) {
        if (cert.staging) continue;
        const expires = Date.parse(cert.expires ?? ''), issued = Number.isFinite(expires), left = expires - this.now();
        // Renewal starts 30 days before expiry, so 14 days left means it keeps failing.
        add(`cert:${cert.name}`, issued ? left < certificateWarning : Boolean(cert.error), {
          sustain: issued ? HOUR : 6 * HOUR, path: 'settings',
          title: `Certificate for ${text(cert.name, 80)} ${!issued ? 'cannot be issued' : left <= 0 ? 'has expired' : 'is not renewing'}`,
          impact: !issued ? 'Impact: HTTPS for this domain does not work.'
            : `Impact: HTTPS ${left <= 0 ? 'is broken since' : 'breaks on'} ${when(expires)}.`,
          action: 'Do: check the Cloudflare token and DNS zone, then retry the certificate.' });
      }
      complete.push('cert:');
    } catch {}
    add('update', Boolean(state.updateFailed), { sustain: 0, recover: 0, path: 'logs', title: 'Security update failed',
      impact: 'Impact: the previous version keeps running without the new fixes.',
      action: 'Do: run `journalctl -u proxy-security-update` on the VPS.' });
    return { found, complete };
  }
  evaluate(state, { found, complete }) {
    const now = this.now(), { conditions } = state;
    for (const key of Object.keys(conditions))
      if (!found.has(key) && complete.some((prefix) => key.startsWith(prefix))) delete conditions[key];
    for (const [key, seen] of found) {
      let condition = conditions[key];
      if (seen.failing) {
        // Time nobody was watching does not count towards a sustained failure.
        if (!condition || (!condition.notified && now - condition.seen > observationGap)) condition = conditions[key] = { since: now };
        delete condition.healthySince;
        Object.assign(condition, { seen: now, title: seen.title });
        if (!condition.notified && now - condition.since >= seen.sustain) {
          condition.notified = now;
          state.outbox.push(this.message(seen.title, [`Since ${when(condition.since)}.`, seen.impact, seen.action], seen.path));
        }
      } else if (condition) {
        if (!condition.notified) { delete conditions[key]; continue; }
        condition.healthySince ??= now;
        if (now - condition.healthySince < (seen.recover ?? recoverAfter)) continue;
        state.outbox.push(this.message(`Recovered: ${condition.title}`,
          [`Back to normal ${when(condition.healthySince)}, after ${duration(condition.healthySince - condition.since)}.`], seen.path));
        delete conditions[key];
      }
    }
  }
  events(state) {
    this.archive.flush();
    const rows = this.archive.db.prepare(`SELECT id,data FROM logs WHERE id>? AND kind IN ('alert','operation')
      ORDER BY id LIMIT 500`).all(state.cursor);
    for (const row of rows) {
      const event = JSON.parse(row.data);
      state.cursor = row.id;
      if (event.type === 'alert' && notices[event.event]) {
        state.outbox.push(this.message(notices[event.event], [`At ${when(event.time)}.`,
          'Do: if this was not you, change PROXY_BOOTSTRAP_TOKEN in the stack environment, redeploy, then remove unknown passkeys in Settings.'], 'settings'));
      } else if (event.event === 'deployment.update_failed') state.updateFailed = event.time;
      else if (event.event === 'deployment.update_succeeded') state.updateFailed = null;
      else if (event.event === 'Deployment rolled back') state.outbox.push(this.message('A deployment was rolled back',
        [`At ${when(event.time)}. The previous version keeps running.`, 'Do: check the deployment events in Logs.'], 'logs'));
    }
  }
  async tick() {
    if (this.busy || !this.config().enabled) return;
    this.busy = true;
    try {
      const state = this.state();
      state.cursor ??= this.archive.latestId();
      this.events(state);
      this.evaluate(state, await this.observe(state));
      state.outbox = state.outbox.slice(-20);
      // Persist before delivery, so a failed or rate-limited send is retried.
      this.store.set('discord-state', state);
      if (state.outbox.length && !(Date.parse(this.status().nextAttempt ?? '') > this.now())) {
        let count = 1, content = state.outbox[0];
        while (count < state.outbox.length && content.length + state.outbox[count].length + 2 <= 2000)
          content += `\n\n${state.outbox[count++]}`;
        await this.send({ content });
        this.store.set('discord-state', { ...state, outbox: state.outbox.slice(count) });
      }
    } finally { this.busy = false; }
  }
  async checkEdge() {
    let available = false;
    this.health = null;
    try {
      const status = await this.edge('/status', { timeout: 5000 });
      available = status.available === true;
      if (available) this.health = status.health ?? null;
    } catch {}
    this.edgeUp = available;
    const previous = this.store.get('edge-availability', { failedSince: null, unavailable: false });
    const state = available ? { failedSince: null, unavailable: false } : {
      failedSince: previous.failedSince ?? this.now(),
      unavailable: previous.unavailable || this.now() - (previous.failedSince ?? this.now()) >= 30000,
    };
    if (state.unavailable !== previous.unavailable)
      this.archive.append({ type: 'alert', service: 'management',
        event: state.unavailable ? 'Edge is unavailable' : 'Edge connection recovered',
        severity: state.unavailable ? 'error' : 'info', time: new Date(this.now()).toISOString() });
    if (JSON.stringify(state) !== JSON.stringify(previous)) this.store.set('edge-availability', state);
  }
  statusFields() {
    const { lastSuccess, nextAttempt } = this.status();
    return { lastSuccess, nextAttempt };
  }
  async test() {
    if (this.busy) throw new Problem(409, 'A delivery is already in progress.');
    this.busy = true;
    try {
      await this.send({ content: 'Proxy: Discord DMs connected. You will only be messaged when something needs attention.' });
      return { ...this.status(), message: 'Test DM sent.' };
    } finally { this.busy = false; }
  }
}
