import { Button } from './controls.jsx';
import { UnstyledButton } from '@mantine/core';
import React, { useState } from 'react';
import { FolderOpen, Pencil, Plus, Trash2, GitPullRequest } from 'lucide-react';
import { api } from './api.js';
import { useToast } from './toasts.jsx';
import { ConfirmDialog } from './dialog.jsx';
import { EmptyState, RowMenu } from './list.jsx';
import { ListSkeleton, LoadError } from './status.jsx';
export default function Folders({ resource, routes, onAdd, onEdit, onEditRoute, onSaved }) {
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
      {catalog.folders.length > 0 && (
        <div className="data-list folder-list">
          <div className="data-head" aria-hidden="true">
            <span>Folder</span><span>Files served</span><span>Used by</span><span />
          </div>
          {catalog.folders.map((folder) => {
            const used = routes.filter((route) => route.staticSite?.directory === folder.directory);
            const git = (catalog.repositories ?? []).some((repo) => repo.directory === folder.directory && repo.git);
            const include = folder.include ?? [], exclude = folder.exclude ?? [];
            const name = folder.directory.split('/')[0].replace(/^./u, (letter) => letter.toLocaleUpperCase());
            return (
              <article className="data-row folder-row" key={folder.directory}>
                <div className="cell-name">
                  <UnstyledButton className="row-open" onClick={() => onEdit(folder)}>{name}</UnstyledButton>
                  <small><code>/sites/{folder.directory}</code></small>
                </div>
                <div className="cell-rules">
                  <span>{include.length ? <>Only <code>{include.join(', ')}</code></> : 'All files'}</span>
                  {exclude.length > 0 && <small>Hides <code>{exclude.join(', ')}</code></small>}
                </div>
                <div className="cell-routes" data-label="Used by">
                  {used.map((route) => (
                    <UnstyledButton key={route.id} className="route-link" onClick={() => onEditRoute(route)}>{route.name}</UnstyledButton>
                  ))}
                  {!used.length && <span className="muted">No route</span>}
                </div>
                <div className="cell-actions">
                  {git && (
                    <Button className="secondary small" aria-label={`Git pull ${folder.directory}`}
                      loading={pulling === folder.directory}
                      disabled={busy || Boolean(pulling && pulling !== folder.directory)}
                      onClick={() => pull(folder.directory)}>
                      <GitPullRequest size={14} />Git pull
                    </Button>
                  )}
                  <RowMenu label={`Actions for ${folder.directory}`} items={[
                    { label: 'Edit', icon: Pencil, disabled: busy || Boolean(pulling), onClick: () => onEdit(folder) },
                    { label: used.length ? 'Remove (in use)' : 'Remove', icon: Trash2, danger: true,
                      disabled: used.length > 0 || busy || Boolean(pulling), onClick: () => setRemoving(folder.directory) },
                  ]} />
                </div>
              </article>
            );
          })}
        </div>
      )}
      {resource.data && !catalog.folders.length && !loadError && (
        <EmptyState icon={FolderOpen} title="No folders configured"
          action={<Button className="primary" onClick={onAdd}><Plus size={16} />Add folder</Button>}>
          A folder under /sites can be served as a static website.
        </EmptyState>
      )}
      {removing && (
        <ConfirmDialog title="Remove folder?" subject={`/sites/${removing}`} action="Remove"
          note="Files stay on disk." busy={busy} onCancel={() => setRemoving(null)} onConfirm={() => remove(removing)} />
      )}
    </section>
  );
}
