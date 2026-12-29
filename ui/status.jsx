// The shared loading and error presentation.
import React, { useEffect, useState } from 'react';
import { Alert, Skeleton } from '@mantine/core';
import { Button } from './controls.jsx';
import { useDelayed } from './resource.js';

export function LoadError({ error, onRetry, busy = false, title }) {
  if (!error) return null;
  return (
    <Alert className="notice load-error" role="alert" color="red" variant="light">
      <span>{title ? `${title} ` : ''}{error.message ?? error}</span>
      {onRetry && <Button className="secondary small" loading={busy} onClick={onRetry}>Retry</Button>}
    </Alert>
  );
}

export function ListSkeleton({ rows = 3, label = 'Loading' }) {
  const visible = useDelayed(true);
  return (
    <div className={`list-skeleton${visible ? ' visible' : ''}`} role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true">
          <Skeleton height={36} width={36} radius="md" animate={false} />
          <span>
            <Skeleton height={12} width={`${28 + ((i * 17) % 24)}%`} animate={false} />
            <Skeleton height={10} width={`${48 + ((i * 23) % 30)}%`} animate={false} />
          </span>
        </div>
      ))}
    </div>
  );
}

// Fixed to the top of the window: progress must never move the page.
export function ProgressBar({ active, label }) {
  const visible = useDelayed(active);
  return (
    <div className={`progress${visible ? ' visible' : ''}`} role="status">
      <i />
      <span className="visually-hidden">{visible ? label : ''}</span>
    </div>
  );
}

// Code-split component that renders synchronously once loaded, so preloaded pages never flash.
export function lazyView(load, fallback = () => <ListSkeleton />) {
  let Component = null, promise = null;
  const preload = () => (promise ??= load().then((module) => (Component = module.default), (error) => {
    promise = null;
    throw error;
  }));
  function View(props) {
    const [, redraw] = useState(0), [failed, setFailed] = useState(false);
    useEffect(() => {
      if (!Component) preload().then(() => redraw(1), () => setFailed(true));
    }, []);
    if (Component) return <Component {...props} />;
    if (failed) return <LoadError error="This page could not be loaded." onRetry={() => window.location.reload()} />;
    return fallback(props);
  }
  View.preload = () => preload().catch(() => {});
  return View;
}
