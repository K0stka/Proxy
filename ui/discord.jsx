import React, { useState } from 'react';
import { Alert, PasswordInput, Switch, TextInput } from '@mantine/core';
import { Button } from './controls.jsx';
import { api } from './api.js';
import Help from './help.jsx';
import { useToast } from './toasts.jsx';
import { mutate, useRemembered, useResource } from './resource.js';
import { LoadError } from './status.jsx';
import SettingsSection from './settings-section.jsx';
import { formatDateTime } from './date-time.js';

export default function DiscordAlerts() {
  const report = useToast();
  const resource = useResource('discord', (signal) => api('/notifications/discord', { signal }), { events: ['notifications'] });
  const status = resource.data;
  const [draft, setDraft] = useRemembered('settings:discord', null), [busy, setBusy] = useState(null);
  const enabled = draft?.enabled ?? status?.enabled ?? false,
    token = draft?.token ?? status?.botToken ?? '',
    recipientId = draft?.recipientId ?? status?.recipientId ?? '';
  const edit = (key, value) => setDraft((old) => ({ ...old, [key]: value }));
  async function action(operation) {
    setBusy(operation);
    try {
      const next = await api(`/notifications/discord${operation === 'test' ? '/test' : ''}`, {
        method: operation === 'save' ? 'PUT' : 'POST',
        ...(operation === 'save' ? { body: { enabled, recipientId: recipientId.trim(), ...(token.trim() ? { botToken: token.trim() } : {}) } } : {}),
      });
      mutate('discord', () => next);
      setDraft(null);
      report(next.message ?? 'Discord alert settings saved.');
    } catch (e) { report(e.message, true); } finally { setBusy(null); }
  }
  return <SettingsSection id="notifications" title="Discord DMs" description="A direct message when something needs you."
    onSubmit={(e) => { e.preventDefault(); action('save'); }}
    aside={<Help label="About Discord notifications">You are messaged only when something needs you: the edge or CrowdSec down, a service unreachable, a certificate not renewing, a nearly full disk, logs not saving, a failed update or rollback, and passkey or recovery code changes. Outages must last a few minutes first, and you are told when they recover. Scanners and bans stay in Logs.</Help>}
    footer={<>
      <Button className="secondary" loading={busy === 'test'} disabled={Boolean(busy) || !status?.configured} onClick={() => action('test')}>Send test DM</Button>
      <Button className="primary" type="submit" loading={busy === 'save'} disabled={Boolean(busy) || !status || !draft}>Save changes</Button>
    </>}>
      <LoadError error={resource.error} onRetry={resource.reload} busy={resource.fetching} />
      {status?.error && <Alert color="yellow">{status.error}</Alert>}
      {status?.active?.length > 0 && <Alert color="yellow" title="Ongoing problems">
        {status.active.map((problem) => <div key={problem.title}>{problem.title}, since {formatDateTime(problem.since)}</div>)}
      </Alert>}
      <Switch label="Enable Discord DMs" checked={enabled} disabled={!status || Boolean(busy)} onChange={(e) => edit('enabled', e.currentTarget.checked)} />
      <PasswordInput label="Bot token"
        description="Discord Developer Portal → your application → Bot → Token."
        value={token} autoComplete="off" maxLength={512} disabled={!status || Boolean(busy)}
        onFocus={(e) => { if (token === status?.botToken) e.currentTarget.select(); }}
        onChange={(e) => edit('token', e.currentTarget.value)} />
      <TextInput label="Recipient user ID" description="Discord → Settings → Advanced → Developer Mode, then right-click your profile → Copy User ID. Share a server with the bot and allow direct messages."
        value={recipientId} maxLength={20} disabled={!status || Boolean(busy)} onChange={(e) => edit('recipientId', e.currentTarget.value)} />
  </SettingsSection>;
}
