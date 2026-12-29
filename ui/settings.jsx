import { Button, NumberField, Disclosure } from './controls.jsx';
import { TextInput, Switch, Stack, Group, Text, Anchor, Alert } from '@mantine/core';
import React, { useState, useEffect } from 'react';
import { Plus, KeyRound, Trash2, Pencil, Copy } from 'lucide-react';
import Modal, { ConfirmDialog } from './dialog.jsx';
import { mutate, useRemembered, useResource } from './resource.js';
import { ListSkeleton, LoadError } from './status.jsx';
import { api } from './api.js';
import { useNavigation } from './navigation.js';
import { compareNames } from './order.js';
import DiscordAlerts from './discord.jsx';
import { RowMenu } from './list.jsx';
import SettingsSection from './settings-section.jsx';
import { formatDateTime as when } from './date-time.js';
import { defaultLogFilters } from '../shared/log-filters.js';
export default function Settings({ state, refresh, report, onLogout }) {
  const { settingsSection } = useNavigation();
  // Only unsaved edits are held locally, so untouched fields follow the server.
  const [edits, setEdits] = useRemembered('settings:edits', {});
  const preferences = { ...state.settings, ...edits };
  const setPreferences = (update) => setEdits((old) => {
    const next = update({ ...state.settings, ...old });
    return Object.fromEntries(Object.entries(next).filter(([key]) => next[key] !== state.settings[key]));
  });
  const [renaming, setRenaming] = useState(null),
    [nameError, setNameError] = useState(''),
    [savingName, setSavingName] = useState(false);
  const [saving, setSaving] = useState({}),
    [linking, setLinking] = useState(false),
    [revoking, setRevoking] = useState(null),
    [revokeBusy, setRevokeBusy] = useState(false),
    [deviceLink, setDeviceLink] = useState(null),
    [copied, setCopied] = useState(false);
  const passkeys = useResource('passkeys', (signal) => api('/auth/passkeys', { method: 'POST', signal }), { events: ['state'] });
  const keys = passkeys.data ?? [];
  useEffect(() => {
    if (settingsSection === 'general') return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(settingsSection)?.scrollIntoView({ block: 'start' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [settingsSection]);
  async function addDevice() {
    setLinking(true);
    try {
      setCopied(false);
      setDeviceLink(
        await api('/auth/devices/link', {
          method: 'POST',
        }),
      );
    } catch (e) {
      report(e.message, true);
    } finally {
      setLinking(false);
    }
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(deviceLink.url);
      setCopied(true);
    } catch {
      report('Could not copy the link. Select it manually.', true);
    }
  }
  async function removeKey(id) {
    setRevokeBusy(true);
    try {
      await api('/auth/passkeys/remove', {
        method: 'POST',
        body: {
          id,
        },
      });
      onLogout();
    } catch (e) {
      report(e.message, true);
      setRevokeBusy(false);
    }
  }
  async function renameKey(e) {
    e.preventDefault();
    setSavingName(true);
    setNameError('');
    try {
      await api('/auth/passkeys/rename', { method: 'POST', body: renaming });
      mutate('passkeys', (keys) =>
        keys.map((key) => (key.id === renaming.id ? { ...key, name: renaming.name.trim() } : key)),
      );
      setRenaming(null);
    } catch (e) {
      setNameError(e.message);
    } finally {
      setSavingName(false);
    }
  }
  async function savePreferences(e, section) {
    e.preventDefault();
    setSaving((old) => ({ ...old, [section]: true }));
    const field = section === 'general' ? 'adminHostname' : section === 'logs' ? 'logFilters' : 'certificates';
    try {
      await api('/preferences', {
        method: 'PUT',
        body: { [field]: field === 'logFilters' ? preferences.logFilters ?? defaultLogFilters : preferences[field] },
      });
      await refresh();
      setEdits(({ [field]: _saved, ...rest }) => rest);
      report('Settings saved');
    } catch (e) {
      report(e.message, true);
    } finally {
      setSaving((old) => ({ ...old, [section]: false }));
    }
  }
  const dirty = { general: 'adminHostname' in edits, logs: 'logFilters' in edits, certificates: 'certificates' in edits };
  function certificate(key, value) {
    setPreferences((p) => ({
      ...p,
      certificates: {
        ...p.certificates,
        [key]: value,
      },
    }));
  }
  return (
    <div className="settings-page">
      <SettingsSection id="general" title="Admin panel" description="Where this panel can be reached." onSubmit={(e) => savePreferences(e, 'general')}
        footer={<Button className="primary" type="submit" loading={saving.general} disabled={!dirty.general}>Save changes</Button>}>
            <TextInput
              label="Public hostname"
              placeholder="proxy.example.com"
              value={preferences.adminHostname}
              description="Leave empty for private access only. The hostname needs a configured domain and certificate."
              onChange={(e) => {
                setPreferences((p) => ({ ...p, adminHostname: e.target.value }));
              }}
            />
            <div className="settings-address">
              <Text size="sm" c="dimmed">
                Private address
              </Text>
              <Anchor href={state.policy.origin} size="sm">
                {state.policy.origin}
              </Anchor>
            </div>
      </SettingsSection>
      <SettingsSection id="logs" title="Log filters" onSubmit={(e) => savePreferences(e, 'logs')}
        description="Applies to Logs events, charts and downloads. Stored logs, security alerts and administration events are retained."
        footer={<Button className="primary" type="submit" loading={saving.logs} disabled={!dirty.logs}>Save changes</Button>}>
            <Switch label="Hide requests from Uptime Kuma"
              description="Matches the Uptime-Kuma/ user agent, regardless of client IP."
              checked={(preferences.logFilters ?? defaultLogFilters).hideUptimeKuma}
              onChange={(e) => { const checked = e.currentTarget.checked; setPreferences((p) => ({ ...p, logFilters: { ...(p.logFilters ?? defaultLogFilters), hideUptimeKuma: checked } })); }} />
            <Switch label="Hide requests from CS2 Renderer"
              description="Matches the AutoTournament-Recorder/1.0 user agent, regardless of client IP."
              checked={(preferences.logFilters ?? defaultLogFilters).hideCS2Renderer ?? defaultLogFilters.hideCS2Renderer}
              onChange={(e) => { const checked = e.currentTarget.checked; setPreferences((p) => ({ ...p, logFilters: { ...(p.logFilters ?? defaultLogFilters), hideCS2Renderer: checked } })); }} />
            <Switch label="Hide requests to the management panel"
              checked={(preferences.logFilters ?? defaultLogFilters).hideManagement}
              onChange={(e) => { const checked = e.currentTarget.checked; setPreferences((p) => ({ ...p, logFilters: { ...(p.logFilters ?? defaultLogFilters), hideManagement: checked } })); }} />
      </SettingsSection>
      <SettingsSection id="certificates" title="Certificates" description="Used to issue and renew the certificate of every domain." onSubmit={(e) => savePreferences(e, 'certificates')}
        footer={<Button className="primary" type="submit" loading={saving.certificates} disabled={!dirty.certificates}>Save changes</Button>}>
            <TextInput
              label="Contact email"
              description="Shared by all domains."
              type="email"
              required
              value={preferences.certificates.email}
              onChange={(e) => certificate('email', e.target.value)}
            />
            <Disclosure
              title="Certificate diagnostics"
              defaultOpen={preferences.certificates.staging}
            >
              <Switch
                label="Use test certificates"
                description="Test certificates cannot enable HTTPS routes."
                checked={preferences.certificates.staging}
                onChange={(e) => certificate('staging', e.target.checked)}
              />
              <NumberField
                label="DNS propagation"
                description="Seconds to wait for the DNS challenge."
                min={10}
                max={600}
                required
                value={preferences.certificates.propagationSeconds}
                onChange={(e) => certificate('propagationSeconds', Number(e.target.value))}
              />
            </Disclosure>
      </SettingsSection>
      <DiscordAlerts />
      <SettingsSection id="access" title="Devices"
        description="Each device registers its own passkey. Add one from a signed-in device with a one-time link, or rename and revoke existing devices here."
        footer={<Button className="secondary" onClick={addDevice} loading={linking}><Plus size={16} />Add device</Button>}>
        <LoadError error={passkeys.error} onRetry={passkeys.reload} busy={passkeys.fetching} />
        {!passkeys.data && !passkeys.error && <ListSkeleton rows={2} label="Loading devices" />}
        {keys.length > 0 && <div className="key-list">
          {keys
            .map((key, index) => ({ ...key, displayName: key.name || `Device ${index + 1}` }))
            .sort((a, b) => compareNames(a.displayName, b.displayName))
            .map((key) => (
              <div className="key-row" key={key.id}>
                <KeyRound size={18} />
                <div>
                  <Text size="sm" fw={600}>{key.displayName}</Text>
                  <Text size="xs" c="dimmed">{key.hostname} · {when(key.created)}</Text>
                </div>
                <RowMenu label={`Actions for ${key.displayName}`} items={[
                  { label: 'Rename', icon: Pencil, onClick: () => { setNameError(''); setRenaming({ id: key.id, name: key.name || '' }); } },
                  { label: 'Revoke and sign out all sessions', icon: Trash2, danger: true, disabled: keys.length < 2, onClick: () => setRevoking(key) },
                ]} />
              </div>
            ))}
        </div>}
      </SettingsSection>
      {revoking && (
        <ConfirmDialog title="Revoke device?" subject={revoking.displayName} action="Revoke"
          note="This signs out all sessions, including this one." busy={revokeBusy}
          onCancel={() => setRevoking(null)} onConfirm={() => removeKey(revoking.id)} />
      )}
      {renaming && (
        <Modal
          title="Name device"
          onClose={() => {
            if (!savingName) setRenaming(null);
          }}
        >
          <form onSubmit={renameKey}>
            <Stack gap="lg">
              <TextInput
                label="Name"
                placeholder="e.g. Laptop or phone"
                autoFocus
                required
                maxLength={80}
                disabled={savingName}
                value={renaming.name}
                onChange={(e) => {
                  setNameError('');
                  setRenaming((key) => ({ ...key, name: e.target.value }));
                }}
              />
              {nameError && (
                <Alert color="red" role="alert">
                  {nameError}
                </Alert>
              )}
              <div className="dialog-actions">
                <Button
                  className="secondary"
                  disabled={savingName}
                  onClick={() => setRenaming(null)}
                >
                  Cancel
                </Button>
                <Button
                  className="primary"
                  type="submit"
                  loading={savingName}
                  disabled={!renaming.name.trim()}
                >
                  Save name
                </Button>
              </div>
            </Stack>
          </form>
        </Modal>
      )}
      {deviceLink && (
        <Modal title="Add device" onClose={() => setDeviceLink(null)}>
          <Text size="sm" c="dimmed">
            Open this link on the new device to register its passkey. The link works once and
            expires {when(deviceLink.expires)}.
          </Text>
          <code className="recovery-code">{deviceLink.url}</code>
          <div className="dialog-actions">
            <Button className="secondary" onClick={() => setDeviceLink(null)}>
              Done
            </Button>
            <Button className="primary" onClick={copyLink}>
              <Copy size={16} />
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
