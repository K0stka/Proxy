import React, { useState } from 'react';
import { Alert, Group, Stack, PasswordInput, Switch, TextInput } from '@mantine/core';
import { Button } from './controls.jsx';
import { api } from './api.js';
import Help from './help.jsx';
import { useToast } from './toasts.jsx';
import { mutate, useRemembered, useResource } from './resource.js';
import { LoadError } from './status.jsx';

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
  return <form onSubmit={(e) => { e.preventDefault(); action('save'); }}>
    <Stack gap="lg">
      <Group justify="space-between"><h2>Discord DMs</h2><Help label="About Discord notifications">DMs are sent for recovery code use, new device enrollment, repeated failed admin sign-ins and CrowdSec outages. Repeated per-request security inspection warnings, recovery notices and other traffic alerts remain in Logs. Repeats are counted together, with at most one automatic DM every five minutes. Enabling starts with new alerts.</Help></Group>
      <LoadError error={resource.error} onRetry={resource.reload} busy={resource.fetching} />
      {status?.error && <Alert color="yellow">{status.error}</Alert>}
      <Switch label="Enable Discord DMs" checked={enabled} disabled={!status || Boolean(busy)} onChange={(e) => edit('enabled', e.currentTarget.checked)} />
      <PasswordInput label="Bot token"
        description="Discord Developer Portal → your application → Bot → Token."
        value={token} autoComplete="off" maxLength={512} disabled={!status || Boolean(busy)}
        onFocus={(e) => { if (token === status?.botToken) e.currentTarget.select(); }}
        onChange={(e) => edit('token', e.currentTarget.value)} />
      <TextInput label="Recipient user ID" description="Discord → Settings → Advanced → Developer Mode, then right-click your profile → Copy User ID. Share a server with the bot and allow direct messages."
        value={recipientId} maxLength={20} disabled={!status || Boolean(busy)} onChange={(e) => edit('recipientId', e.currentTarget.value)} />
      <Group justify="flex-end">
        <Button className="secondary" loading={busy === 'test'} disabled={Boolean(busy) || !status?.configured} onClick={() => action('test')}>Send test DM</Button>
        <Button className="primary" type="submit" loading={busy === 'save'} disabled={Boolean(busy) || !status}>Save changes</Button>
      </Group>
    </Stack>
  </form>;
}
