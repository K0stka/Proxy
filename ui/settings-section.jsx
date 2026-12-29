import React from 'react';
import { Stack } from '@mantine/core';

/** One settings block: what it is on the left, its fields and actions in a card. */
export default function SettingsSection({ id, title, description, aside, footer, onSubmit, children }) {
  const Card = onSubmit ? 'form' : 'div';
  return (
    <section id={id} className="settings-section" aria-labelledby={`${id}-heading`}>
      <header>
        <div><h2 id={`${id}-heading`}>{title}</h2>{aside}</div>
        {description && <p>{description}</p>}
      </header>
      <Card className="settings-card" onSubmit={onSubmit}>
        <Stack gap="lg">{children}</Stack>
        {footer && <footer>{footer}</footer>}
      </Card>
    </section>
  );
}
