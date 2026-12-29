import { Button } from './controls.jsx';
import { Paper, Tooltip } from '@mantine/core';
import React, { useState } from 'react';
import { FolderOpen, Pencil, Trash2, GitPullRequest } from 'lucide-react';
import { api } from './api.js';
import { useToast } from './toasts.jsx';
import { ConfirmDialog } from './dialog.jsx';
import { ListSkeleton, LoadError } from './status.jsx';
export default function Folders({ resource, onEdit, onSaved }) {
  const [removing, setRemoving] = useState(null);
  const catalog = resource.data ?? { folders: [] };
  const loadError = resource.error ?? (catalog.error ? { message: catalog.error } : null);
  const report = useToast();
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(null);
  async function pull(directory) {
    setPulling(directory);
    try {
      const updated = await api('/sites/pull', { method: 'POST', body: { directory } });
      await onSaved(updated.changed ? 'Folder updated' : 'Already up to date');
    } catch (e) {
      report(e.message, true);
    } finally {
      setPulling(null);
    }
  }
  async function remove(directory) {
    setBusy(true);
    try {
      await api('/sites/config', {
        method: 'DELETE',
        body: {
          directory,
        },
      });
      await onSaved('Folder removed');
      setRemoving(null);
    } catch (e) {
      report(e.message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="folders-section" aria-label="Folders">
      <LoadError error={loadError} onRetry={resource.reload} busy={resource.fetching} />
      {!resource.data && !resource.error && <ListSkeleton label="Loading folders" />}
      {catalog.folders.length > 0 && <div className="folder-grid">
        {catalog.folders.map((folder) => (
          <Paper
            className="folder-card"
            key={folder.directory}
            component="article"
            withBorder={true}
          >
            <div className="service-icon"><FolderOpen size={20} /></div>
            <h3 className="folder-name">
              {folder.directory.split('/')[0].replace(/^./u, (letter) => letter.toLocaleUpperCase())}
            </h3>
            <code className="folder-path">/sites/{folder.directory}</code>
            <div className="folder-actions">
              <Tooltip label="Edit folder">
                <Button
                  className="icon-button"
                  aria-label={`Edit ${folder.directory}`}
                  onClick={() => onEdit(folder)}
                  disabled={busy || Boolean(pulling)}
                >
                  <Pencil size={17} />
                </Button>
              </Tooltip>
              {(catalog.repositories ?? []).some(
                (repo) => repo.directory === folder.directory && repo.git,
              ) && (
                <Tooltip label="Git pull">
                  <Button
                    className="icon-button"
                    aria-label={`Git pull ${folder.directory}`}
                    loading={pulling === folder.directory}
                    disabled={busy || Boolean(pulling && pulling !== folder.directory)}
                    onClick={() => pull(folder.directory)}
                  >
                    <GitPullRequest size={17} />
                  </Button>
                </Tooltip>
              )}
              <Tooltip label="Remove folder">
                <Button
                  className="icon-button"
                  aria-label={`Remove ${folder.directory}`}
                  color="red.6"
                  disabled={busy || Boolean(pulling)}
                  onClick={() => setRemoving(folder.directory)}
                >
                  <Trash2 size={17} />
                </Button>
              </Tooltip>
            </div>
          </Paper>
        ))}
      </div>}
      {resource.data && !catalog.folders.length && !loadError && (
        <div className="empty-state">
          <FolderOpen size={28} />
          <h2>No folders configured</h2>
        </div>
      )}
      {removing && (
        <ConfirmDialog title="Remove folder?" subject={`/sites/${removing}`} action="Remove"
          note="Files stay on disk." busy={busy} onCancel={() => setRemoving(null)} onConfirm={() => remove(removing)} />
      )}
    </section>
  );
}
