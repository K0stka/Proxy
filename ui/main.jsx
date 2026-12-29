import { Button } from './controls.jsx';
import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import { Waypoints, KeyRound, Fingerprint, CircleAlert, Smartphone } from 'lucide-react';
import { api, setCSRF, onUnauthorized } from './api.js';
import Workspace, { loadState } from './workspace.jsx';
import { clearResources, prefetch, useDelayed } from './resource.js';
import { ToastProvider } from './toasts.jsx';
import { MantineProvider, createTheme, PasswordInput, TextInput, Text, Alert } from '@mantine/core';
import '@mantine/core/styles.css';
import './style.css';
function AuthScreen({ status, onAuth }) {
  const [token, setToken] = useState(''),
    [code, setCode] = useState(''),
    [recover, setRecover] = useState(status.enrolled && status.originEnrolled === false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      let result;
      if (recover)
        result = await api('/auth/recover', {
          method: 'POST',
          body: {
            code,
          },
        });
      else if (!status.enrolled) {
        const optionsJSON = await api('/auth/register/options', {
          method: 'POST',
          body: {
            token,
          },
        });
        const response = await startRegistration({
          optionsJSON,
        });
        result = await api('/auth/register/verify', {
          method: 'POST',
          body: response,
        });
      } else {
        const optionsJSON = await api('/auth/login/options', {
          method: 'POST',
        });
        const response = await startAuthentication({
          optionsJSON,
        });
        result = await api('/auth/login/verify', {
          method: 'POST',
          body: response,
        });
      }
      setCSRF(result.csrf);
      if (recover && status.originEnrolled === false) {
        try {
          const optionsJSON = await api('/auth/register/options', {
            method: 'POST',
          });
          const response = await startRegistration({
            optionsJSON,
          });
          const registered = await api('/auth/register/verify', {
            method: 'POST',
            body: response,
          });
          setCSRF(registered.csrf);
          result = registered;
        } catch {
          // Recovery already signed in; passkey setup can be completed later.
          onAuth(result);
          return;
        }
      }
      onAuth(result);
    } catch (e) {
      setError(e.name === 'NotAllowedError' ? 'Passkey prompt cancelled' : e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-shell">
      <div className="auth-panel">
        <div className="brand">
          <span className="brand-mark">
            <Waypoints />
          </span>
          Proxy
        </div>
        <div className="auth-symbol">
          <Fingerprint size={32} />
        </div>
        <h1>{recover ? 'Recovery' : status.enrolled ? 'Sign in' : 'Set up Proxy'}</h1>
        <form onSubmit={submit}>
          {recover ? (
            <PasswordInput
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              label="Recovery code"
              description={
                status.originEnrolled === false && status.enrolled
                  ? 'Use PROXY_BOOTSTRAP_TOKEN from Komodo to authorize a passkey for this hostname.'
                  : 'The same PROXY_BOOTSTRAP_TOKEN used during setup. This code does not rotate.'
              }
            />
          ) : (
            !status.enrolled && (
              <PasswordInput
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
                label={'Enrollment token'}
                description={'PROXY_BOOTSTRAP_TOKEN from Komodo.'}
              />
            )
          )}
          {error && (
            <Alert className="notice error" role="alert" color="red" variant="light">
              {error}
            </Alert>
          )}
          <Button className="primary full" disabled={busy} type="submit">
            <KeyRound size={17} />
            {busy
              ? 'Waiting…'
              : recover
                ? 'Recover access'
                : status.enrolled
                  ? 'Sign in with a passkey'
                  : 'Create passkey'}
          </Button>
        </form>
        {status.enrolled && (
          <Button
            className="text-button"
            onClick={() => {
              setRecover(!recover);
              setError('');
            }}
          >
            {recover ? 'Back to sign in' : 'Lost your passkey?'}
          </Button>
        )}
      </div>
    </div>
  );
}
function DeviceSetup({ token, onAuth }) {
  const [name, setName] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const optionsJSON = await api('/auth/devices/options', {
        method: 'POST',
        body: {
          token,
          name,
        },
      });
      const response = await startRegistration({
        optionsJSON,
      });
      const result = await api('/auth/devices/verify', {
        method: 'POST',
        body: response,
      });
      setCSRF(result.csrf);
      window.history.replaceState(null, '', '/');
      onAuth(result);
    } catch (e) {
      setError(e.name === 'NotAllowedError' ? 'Passkey prompt cancelled. Try again.' : e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-shell">
      <div className="auth-panel">
        <div className="brand">
          <span className="brand-mark">
            <Waypoints />
          </span>
          Proxy
        </div>
        <div className="auth-symbol">
          <Smartphone size={32} />
        </div>
        <h1>Add this device</h1>
        <form onSubmit={submit}>
          <Text size="sm" c="dimmed">
            This one-time link was created on an existing device. Register a passkey to sign in
            here.
          </Text>
          <TextInput
            label="Device name"
            placeholder="e.g. Laptop or phone"
            autoComplete="off"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {error && (
            <Alert className="notice error" role="alert" color="red" variant="light">
              {error}
            </Alert>
          )}
          <Button className="primary full" disabled={busy} type="submit">
            <KeyRound size={17} />
            {busy ? 'Waiting…' : 'Register this device'}
          </Button>
        </form>
      </div>
    </div>
  );
}
// Remembering that this browser was signed in lets the app shell paint immediately.
const SIGNED_IN = 'proxy-signed-in';
const remembered = () => {
  try { return localStorage.getItem(SIGNED_IN) === '1'; } catch { return false; }
};
function rememberSignIn(value) {
  try { value ? localStorage.setItem(SIGNED_IN, '1') : localStorage.removeItem(SIGNED_IN); } catch { /* Only a paint hint. */ }
}
function Loading() {
  return useDelayed(true) ? (
    <div className="loading" role="status">
      <Waypoints />
      Loading…
    </div>
  ) : null;
}
function App() {
  const [status, setStatus] = useState(null),
    [error, setError] = useState(''),
    [assumed] = useState(remembered);
  const deviceToken =
    window.location.pathname.replace(/\/+$/, '') === '/device'
      ? window.location.hash.slice(1)
      : null;
  const load = async () => {
    try {
      const s = await api('/auth/status');
      setCSRF(s.csrf);
      setStatus(s);
      setError('');
      rememberSignIn(s.authenticated);
      if (!s.authenticated) clearResources();
    } catch (e) {
      setError(e.message);
    }
  };
  const signedOut = () => {
    setCSRF('');
    rememberSignIn(false);
    // Before the first status answer, let that answer decide which sign-in screen to show.
    setStatus((old) => old && { ...old, authenticated: false });
    clearResources();
  };
  useEffect(() => {
    onUnauthorized(signedOut);
    if (assumed && deviceToken === null) prefetch('state', loadState);
    load();
  }, []);
  const completeAuth = () => {
    rememberSignIn(true);
    setStatus({
      enrolled: true,
      authenticated: true,
    });
  };
  if (error && !status)
    return (
      <div className="auth-shell">
        <div className="auth-panel">
          <CircleAlert />
          <h1>Cannot reach Proxy.</h1>
          <p role="alert">{error}</p>
          <Button className="secondary" onClick={load}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (deviceToken !== null)
    return status ? <DeviceSetup token={deviceToken} onAuth={completeAuth} /> : <Loading />;
  if (status?.authenticated || (!status && assumed))
    return <Workspace ready={Boolean(status)} onLogout={signedOut} />;
  return status ? <AuthScreen status={status} onAuth={completeAuth} /> : <Loading />;
}
const theme = createTheme({
  primaryColor: 'teal',
  primaryShade: 6,
  colors: {
    teal: [
      '#e9f6f3', '#ceebe3', '#a0d7c9', '#6fc1ad', '#45ad92',
      '#29977e', '#1d816c', '#156b5a', '#105648', '#0b453a',
    ],
  },
  defaultRadius: 'md',
  fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  headings: {
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    fontWeight: '600',
  },
  components: {
    Button: {
      defaultProps: {
        fw: 550,
      },
    },
    TextInput: {
      defaultProps: {
        size: 'sm',
      },
    },
    Select: {
      defaultProps: {
        size: 'sm',
      },
    },
    TagsInput: {
      defaultProps: {
        size: 'sm',
      },
    },
  },
});
// The modal scroll lock injects a <style>; it reads its CSP nonce from this global.
window.__webpack_nonce__ = document.querySelector('meta[name="style-nonce"]')?.content;
createRoot(document.getElementById('root')).render(
  <MantineProvider
    theme={theme}
    defaultColorScheme="auto"
    getStyleNonce={() => document.querySelector('meta[name="style-nonce"]')?.content}
  >
    <ToastProvider>
      <App />
    </ToastProvider>
  </MantineProvider>,
);
