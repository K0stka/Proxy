import React, { useState } from 'react';
import { Alert, Group, Stack, TextInput, Textarea } from '@mantine/core';
import { Button } from './controls.jsx';
import Modal from './dialog.jsx';

/** `onAllow(ip, note)` returns an error message, or nothing once the address is allowed. */
export default function AllowDialog({ address = '', onClose, onAllow }) {
  const [ip, setIp] = useState(address), [note, setNote] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    let message;
    try { message = await onAllow(ip.trim(), note); } catch (failure) { message = failure.message; }
    setBusy(false);
    if (message) setError(message); else onClose();
  }
  return (
    <Modal title="Allow address" onClose={() => !busy && onClose()}>
      <form onSubmit={submit}>
        <Stack gap="lg">
          <TextInput autoFocus label="IP address" placeholder="192.0.2.18" value={ip} onChange={(e) => setIp(e.currentTarget.value)} error={error} required />
          <Textarea label="Note" placeholder="Why is this address trusted?" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Alert color="yellow">This address will bypass all HTTP protection. Any current ban will be removed.</Alert>
          <Group justify="flex-end">
            <Button className="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button className="primary" type="submit" loading={busy}>Allow address</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
