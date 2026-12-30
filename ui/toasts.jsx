import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Check, CircleAlert, X } from 'lucide-react';

const ToastContext = createContext();

function Toast({ item, dismiss }) {
  const duration = item.error ? 8000 : 4000;
  // Reading or reaching for a toast holds it on screen.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => dismiss(item.id), duration);
    return () => clearTimeout(timer);
  }, [item, dismiss, duration, held]);
  return (
    <div
      className={`toast ${item.error ? 'bad' : 'ok'}${held ? ' held' : ''}`}
      role={item.error ? 'alert' : 'status'}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="toast-icon">{item.error ? <CircleAlert size={17} /> : <Check size={17} />}</span>
      <p>{item.message}</p>
      <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(item.id)}><X size={15} /></button>
      <i style={{ animationDuration: `${duration}ms` }} />
    </div>
  );
}

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const dismiss = useCallback(
    (id) => setItems((items) => items.filter((item) => item.id !== id)),
    [],
  );
  const notify = useCallback((message, error = false) => {
    if (!message) return;
    setItems((items) => {
      if (items.some((item) => item.message === message && item.error === error)) return items;
      return [...items.slice(-3), { id: crypto.randomUUID(), message, error }];
    });
  }, []);
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div className="toast-stack" aria-label="Notifications">
        {items.map((item) => (
          <Toast key={item.id} item={item} dismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
