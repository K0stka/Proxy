import React from 'react';
import { Modal as MantineModal, Stack } from '@mantine/core';
import { Button } from './controls.jsx';
export default function Modal({ title, children, onClose, size }) {
  return (
    <MantineModal
      opened
      onClose={onClose}
      title={title}
      size={size}
      centered
      closeOnClickOutside
      padding="xl"
      radius="lg"
    >
      <Stack gap="lg">{children}</Stack>
    </MantineModal>
  );
}

// Every destructive action is confirmed the same way.
export function ConfirmDialog({ title, subject, note, action = 'Delete', busy = false, onCancel, onConfirm }) {
  return (
    <Modal title={title} onClose={() => !busy && onCancel()}>
      <p className="confirm-subject">{subject}</p>
      {note && <p>{note}</p>}
      <div className="dialog-actions">
        <Button className="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button className="primary" color="red.8" loading={busy} onClick={onConfirm}>{action}</Button>
      </div>
    </Modal>
  );
}
