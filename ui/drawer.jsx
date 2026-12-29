import React from 'react';
import { Drawer } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';

// Every record opens the same way: a side panel on desktop, a bottom sheet on phones.
export default function DetailDrawer({ title, onClose, children }) {
  const phone = useMediaQuery('(max-width: 760px)');
  return (
    <Drawer opened onClose={onClose} title={title} position={phone ? 'bottom' : 'right'} size={phone ? '88%' : 520}
      padding="lg" classNames={{ content: 'detail-drawer' }}>
      {children}
    </Drawer>
  );
}

export function Fields({ items }) {
  return (
    <dl className="fields">
      {items.filter(Boolean).map(([label, value, actions]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd><span>{value}</span>{actions && <span className="field-actions">{actions}</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
