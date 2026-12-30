import { portRanges, formatPorts, samePorts } from '../shared/ports.js';
import { Button, SelectField, NumberField, Disclosure } from './controls.jsx';
import { Autocomplete, TagsInput, Stepper, Group, Alert, TextInput, Switch, Checkbox } from '@mantine/core';
import React, { useState, useEffect, useRef } from 'react';
import { useMediaQuery } from '@mantine/hooks';
import {
  ArrowLeft,
  ArrowRight,
  CornerUpRight,
  Check,
  Globe,
  FolderOpen,
  Cable,
  Radio,
  File,
  Server as ServerIcon,
} from 'lucide-react';
import { api } from './api.js';
import { useDebounced, useResource } from './resource.js';
import { LoadError } from './status.jsx';
import { byName, compareNames } from './order.js';
import { useNavigation, useWizardField } from './navigation.js';
import {
  blankSite,
  folderRules,
  isWebsite,
  listener,
  destination,
  kindName,
  portLabel,
  serviceEndpoints,
  machineName,
  routeSubdomain,
} from './routes.js';
export function Wizard({
  title,
  heading: name,
  steps,
  step,
  onStep,
  onClose,
  busy,
  children,
  onSubmit,
  submitLabel,
  error,
  canContinue = true,
  onValidate,
  sectioned = false,
}) {
  const heading = useRef(null);
  const mobile = useMediaQuery('(max-width: 760px)', undefined, { getInitialValueInEffect: false });
  const [validating, setValidating] = useState(false),
    [validationError, setValidationError] = useState('');
  const disabled = busy || validating;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('.workspace')?.scrollTo({ top: 0, behavior: 'instant' });
  }, [step]);
  return (
    <main className="wizard-shell">
      <div className={`wizard-body${steps.length === 1 ? ' single-page' : ''}${sectioned ? ' sectioned' : ''}`}>
        {steps.length > 1 && (
          <nav className="wizard-steps" aria-label="Progress">
            <Stepper
              active={step}
              orientation={mobile ? 'horizontal' : 'vertical'}
              size="sm"
              iconSize={28}
              allowNextStepsSelect={false}
            >
              {steps.map((label) => (
                <Stepper.Step key={label} label={label} allowStepSelect={false} />
              ))}
            </Stepper>
          </nav>
        )}
        <section className="wizard-main">
          <div className="wizard-heading">
            <span className="hint">{title}</span>
            <h1 ref={heading} tabIndex={-1}>
              {name ?? steps[step]}
            </h1>
          </div>
          <form
            onChangeCapture={() => setValidationError('')}
            onSubmit={async (e) => {
              e.preventDefault();
              if (disabled || !canContinue) return;
              if (step === steps.length - 1) return onSubmit();
              setValidationError('');
              setValidating(true);
              try {
                await onValidate?.(step);
                onStep(step + 1);
              } catch (e) {
                setValidationError(e.message);
              } finally {
                setValidating(false);
              }
            }}
          >
            <fieldset disabled={disabled}>{children}</fieldset>
            {(validationError || error) && (
              <Alert className="notice error" role="alert" color="red" variant="light">
                {validationError || error}
              </Alert>
            )}
            <div className="wizard-actions">
              <Button
                type="button"
                className="secondary"
                disabled={disabled}
                onClick={() => {
                  if (step === 0) return onClose();
                  setValidationError('');
                  onStep(step - 1);
                }}
              >
                {step > 0 && <ArrowLeft size={16} />}
                {step === 0 ? 'Cancel' : 'Back'}
              </Button>
              <Button className="primary" disabled={disabled || !canContinue} type="submit">
                {validating
                  ? 'Checking…'
                  : busy
                    ? 'Applying…'
                    : step === steps.length - 1
                      ? submitLabel
                      : 'Continue'}
                {step === steps.length - 1 ? <Check size={16} /> : <ArrowRight size={16} />}
              </Button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
}
export function SitePicker({
  value,
  onChange,
  onStatus,
  editRules = false,
  fixedDirectory = false,
}) {
  const [showAll, setShowAll] = useState(false),
    [search, setSearch] = useState('');
  const sites = useResource('sites', loadSites, { events: ['state'], enabled: !fixedDirectory });
  const catalog = sites.data ?? { folders: [] };
  const catalogError = sites.error?.message ?? catalog.error;
  const callback = useRef(onStatus);
  callback.current = onStatus;
  const key = JSON.stringify(value ?? null);
  const checkedKey = useDebounced(key, 250);
  const inspect = useResource(`inspect:${checkedKey}`,
    (signal) => api('/sites/inspect', { method: 'POST', body: JSON.parse(checkedKey), signal }),
    { enabled: Boolean(value?.directory) && checkedKey === key });
  // The last preview stays on screen while changed rules are checked.
  const inspection = value?.directory ? inspect.data : null;
  const current = key === checkedKey && inspect.data !== undefined && !inspect.previous;
  const error = key === checkedKey ? inspect.error?.message : null;
  const pending = Boolean(value?.directory) && !current && !error;
  useEffect(() => {
    callback.current?.(current && !error && value?.directory ? inspect.data : null);
  }, [current, error, inspect.data, key]);
  function toggle(file) {
    const hidden = value.exclude.includes(file.path);
    const exclude = hidden
      ? value.exclude.filter((p) => p !== file.path)
      : [...value.exclude, file.path];
    onChange({
      ...value,
      exclude,
    });
  }
  const files = (inspection?.files ?? []).toSorted((a, b) => compareNames(a.path, b.path));
  return (
    <div className="site-picker">
      {!fixedDirectory && (
        <SelectField
          value={value?.directory ?? ''}
          required
          onChange={(e) =>
            onChange({
              ...value,
              directory: e.target.value,
            })
          }
          label={'Folder'}
        >
          <option value="">Choose a folder</option>
          {catalog.folders.map((folder) => (
            <option key={folder.directory} value={folder.directory}>
              /sites/{folder.directory}
            </option>
          ))}
        </SelectField>
      )}
      {!fixedDirectory && <LoadError error={catalogError} onRetry={sites.reload} busy={sites.fetching} />}
      {!fixedDirectory && sites.data && !catalogError && !catalog.folders.length && (
        <p className="hint">No folders configured. Add one in Folders.</p>
      )}
      {editRules && (
        <>
          <div className="file-patterns">
            <TagsInput
              label="Include patterns"
              description="Leave empty to include all files."
              value={value.include}
              placeholder="*.html or assets/**"
              splitChars={['\n']}
              onChange={(include) =>
                onChange({
                  ...value,
                  include,
                })
              }
            />
            <TagsInput
              label="Exclude patterns"
              value={value.exclude}
              placeholder="private/** or **/*.map"
              splitChars={['\n']}
              onChange={(exclude) =>
                onChange({
                  ...value,
                  exclude,
                })
              }
            />
          </div>
        </>
      )}
      {pending && (
        <p className="hint" role="status">
          Checking files…
        </p>
      )}
      <LoadError error={error} onRetry={inspect.reload} />
      {inspection && (
        <div className={`site-preview${pending ? ' is-stale' : ''}`}>
          <div className="file-summary">
            <strong>{inspection.count} exposed</strong>
            <span>{files.length - inspection.count} hidden</span>
          </div>
          {editRules ? (
            <>
              <TextInput
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search paths"
                label={'Find a file'}
                className="file-search"
              />
              <div className="file-list">
                {files
                  .filter((file) => file.path.toLowerCase().includes(search.toLowerCase()))
                  .slice(0, showAll || search ? files.length : 10)
                  .map((file) => (
                    <Checkbox
                      key={file.path}
                      checked={file.allowed}
                      disabled={
                        file.reason === 'Dotfile' ||
                        file.reason === 'Symlink' ||
                        (!file.allowed && !value.exclude.includes(file.path))
                      }
                      onChange={() => toggle(file)}
                      label={
                        <>
                          <File size={14} />
                          <code>{file.path}</code>
                          {file.reason && <small>{file.reason}</small>}
                        </>
                      }
                      className={`file-row ${file.allowed ? '' : 'file-hidden'}`}
                    />
                  ))}
              </div>
              {files.length > 10 && !search && (
                <Button type="button" className="text-button" onClick={() => setShowAll(!showAll)}>
                  {showAll ? 'Show less' : `Show all ${files.length} files`}
                </Button>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
const loadSites = async (signal) => {
  const next = await api('/sites', { signal });
  return { ...next, folders: next.folders.toSorted(byName) };
};
/** A titled card on the single-page editor; the create steps already have their own heading. */
function Section({ title, titled, children }) {
  return titled ? <section className="form-section"><h2>{title}</h2>{children}</section> : children;
}
function Summary({ route }) {
  return (
    <dl className="review-list">
      <div>
        <dt>Name</dt>
        <dd>{route.name}</dd>
      </div>
      <div>
        <dt>Type</dt>
        <dd>{kindName[route.kind]}</dd>
      </div>
      <div>
        <dt>Address</dt>
        <dd>{listener(route)}</dd>
      </div>
      <div>
        <dt>Destination</dt>
        <dd>{destination(route)}</dd>
      </div>
      {route.kind === 'redirect' && (
        <div><dt>Redirect</dt><dd>{route.redirectStatus === 301 ? 'Permanent (301)' : 'Temporary (302)'}</dd></div>
      )}
      {samePorts(route) && (
        <div>
          <dt>Ports</dt>
          <dd>{portRanges(route).reduce((count, { start, end }) => count + end - start + 1, 0)} · same port on destination</dd>
        </div>
      )}
      {route.sourceCIDRs.length > 0 && (
        <div>
          <dt>Allowed sources</dt>
          <dd>{route.sourceCIDRs.join(', ')}</dd>
        </div>
      )}
    </dl>
  );
}
export default function RouteWizard({ initial, state, onClose, onSaved, publishOnly = false }) {
  const { step, setStep } = useNavigation();
  const editing = Boolean(initial.id) && !publishOnly;
  const [route, setRoute] = useWizardField('route', {
    ...initial,
    ports: initial.ports || (['tcp', 'udp'].includes(initial.kind) ? formatPorts(portRanges(initial)) : ''),
    staticSite: initial.staticSite ?? null,
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [check, setCheck] = useState(null);
  const [cidrs, setCIDRs] = useWizardField('cidrs', initial.sourceCIDRs.join('\n'));
  const initialDomain =
    state.domains.find(
      (d) => initial.hostname === d.name || initial.hostname.endsWith(`.${d.name}`),
    )?.name ??
    state.domains[0]?.name ??
    '';
  const [domain, setDomain] = useWizardField('domain', initialDomain),
    [customSubdomain, setSubdomain] = useWizardField(
      'subdomain',
      initial.hostname
        ? initial.hostname === initialDomain
          ? ''
          : initial.hostname.slice(0, -initialDomain.length - 1)
        : routeSubdomain(initial.name),
    );
  const [subdomainEdited, setSubdomainEdited] = useWizardField(
    'subdomainEdited',
    Boolean(initial.id || initial.hostname),
  );
  const subdomain = subdomainEdited ? customSubdomain : routeSubdomain(route.name) || 'service';
  const set = (key, value) =>
    setRoute((r) => ({
      ...r,
      [key]: value,
    }));
  const steps = publishOnly
    ? ['Review & enable']
    : editing
      ? ['Route settings']
      : ['Details', 'Destination', 'Address', 'Review'];
  const endpoints = serviceEndpoints(state.discovery.services, route.kind);
  const reviewed = {
    ...route,
    hostname: isWebsite(route)
      ? `${subdomain && state.domains.find((d) => d.name === domain)?.subdomains ? subdomain + '.' : ''}${domain}`
      : '',
    sourceCIDRs: cidrs.split(/[\s,]+/).filter(Boolean),
  };
  async function save() {
    setBusy(true);
    setError('');
    try {
      if (publishOnly)
        await api(`/routes/${initial.id}/publish`, {
          method: 'POST',
        });
      else
        await api(initial.id ? `/routes/${initial.id}` : '/routes', {
          method: initial.id ? 'PUT' : 'POST',
          body: reviewed,
        });
      await onSaved(publishOnly ? 'Enabled' : 'Route saved');
    } catch (e) {
      if (!publishOnly && !editing && [400, 409].includes(e.status)) setStep(2);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function sourceChange(key) {
    const endpoint = endpoints.find((e) => e.key === key);
    if (endpoint?.reason) return;
    if (!endpoint) {
      set('source', null);
      return;
    }
    const { service, port } = endpoint;
    setRoute((r) => ({
      ...r,
      targetHost: port.targetHost,
      targetPort: port.hostPort,
      portStart: route.kind === 'udp' ? port.hostPort : r.portStart,
      portEnd: route.kind === 'udp' ? port.hostPort : r.portEnd,
      ports: route.kind === 'udp' ? String(port.hostPort) : r.ports,
      source: {
        server: service.server,
        container: service.name,
        containerId: service.containerId,
        containerPort: port.containerPort,
      },
    }));
  }
  const selected = route.source
    ? (endpoints.find(
        (e) =>
          e.service.containerId === route.source.containerId &&
          e.service.server === route.source.server &&
          e.port.targetHost === route.targetHost &&
          e.port.hostPort === route.targetPort,
      )?.key ?? '')
    : '';
  const validFiles = route.kind !== 'static' || Boolean(check);
  return (
    <Wizard
      title={publishOnly ? 'Enable route' : initial.id ? 'Edit route' : 'Create route'}
      heading={editing ? initial.name : undefined}
      sectioned={editing}
      steps={steps}
      step={editing ? 0 : step}
      onStep={(s) => {
        setError('');
        setStep(s);
      }}
      onClose={onClose}
      busy={busy}
      onSubmit={save}
      onValidate={(step) =>
        api('/validate', {
          method: 'POST',
          body: {
            kind: 'route',
            step,
            value: reviewed,
          },
        })
      }
      submitLabel={
        publishOnly
          ? 'Enable route'
          : initial.published
            ? 'Apply changes'
            : initial.id
              ? 'Save changes'
              : 'Create route'
      }
      error={error}
      canContinue={
        !((editing || step === 1) && !validFiles) && (!publishOnly || state.edge.available)
      }
    >
      {!publishOnly && (editing || step === 0) && (
        <Section title="General" titled={editing}>
          <TextInput
            required
            maxLength={80}
            autoComplete="off"
            value={route.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="Portfolio"
            label="Name"
          />
          <div className="type-grid" role="group" aria-label="Type">
            {[
              ['http', 'Service', Globe, 'Proxy a web service'],
              ['static', 'Static site', FolderOpen, 'Serve a folder'],
              ['redirect', 'Redirect', CornerUpRight, 'Send visitors to another URL'],
              ['tcp', 'TCP', Cable, 'Forward a TCP port'],
              ['udp', 'UDP', Radio, 'Forward a port or block'],
            ].map(([kind, label, Icon, hint]) => (
              <Button
                key={kind}
                className="type-choice"
                type="button"
                aria-pressed={route.kind === kind}
                onClick={() =>
                  setRoute((r) =>
                    r.kind === kind
                      ? r
                      : {
                          ...r,
                          kind,
                          path: '/',
                          redirectURL: '',
                          ports: ['tcp', 'udp'].includes(kind) ? String(r.portStart) : '',
                          staticSite: kind === 'static' ? (r.staticSite ?? blankSite('')) : null,
                          streamTLS: false,
                          proxyProtocol: false,
                          upstreamTLS: false,
                          source: null,
                          portEnd: r.portStart,
                        },
                  )
                }
              >
                <Icon size={18} />
                <strong>{label}</strong>
                <span>{hint}</span>
                {route.kind === kind && <Check size={15} />}
              </Button>
            ))}
          </div>
        </Section>
      )}
      {!publishOnly &&
        (editing || step === 1) && (
        <Section title="Destination" titled={editing}>
        {route.kind === 'redirect' ? (
          <>
            <TextInput
              required type="url" label="Destination URL"
              description="All matching requests go to this exact URL."
              placeholder="https://example.com/new-address"
              value={route.redirectURL}
              onChange={(e) => set('redirectURL', e.target.value)}
            />
            <SelectField label="Redirect type" value={route.redirectStatus} onChange={(e) => set('redirectStatus', Number(e.target.value))}>
              <option value="302">Temporary (302)</option>
              <option value="301">Permanent (301)</option>
            </SelectField>
          </>
        ) : route.kind === 'static' ? (
          <SitePicker
            value={route.staticSite}
            onChange={(value) => set('staticSite', folderRules(state, value.directory))}
            onStatus={setCheck}
          />
        ) : (
          <>
            <SelectField
              value={route.source && !selected ? 'saved' : selected}
              onChange={(e) => sourceChange(e.target.value)}
              label={'Service'}
            >
              <option value="">Custom endpoint</option>
              {route.source && !selected && (
                <option value="saved">{route.source.container} · saved endpoint</option>
              )}
              {endpoints.map((e) => (
                <option value={e.key} key={e.key} disabled={Boolean(e.reason)}>
                  {e.service.serverName} / {e.service.name} · {portLabel(e.port)}
                  {e.reason ? ` · ${e.reason}` : ''}
                </option>
              ))}
            </SelectField>
            {!endpoints.length && (
              <p className="hint">
                No {route.kind === 'udp' ? 'UDP' : 'TCP'} ports discovered. Check Services or use a
                custom endpoint.
              </p>
            )}
            {!route.source && (
              <>
                <div className="field-pair">
                  <Autocomplete
                    required
                    value={route.targetHost}
                    onChange={(targetHost) => setRoute((r) => ({ ...r, targetHost, source: null }))}
                    label="Destination IP"
                    placeholder="Pick a machine or type an address"
                    autoComplete="off"
                    data={[...new Set(state.discovery.servers.map((server) => server.address).filter(Boolean))]}
                    // Names are searchable too, and a chosen address still offers every machine.
                    filter={({ options, search }) => {
                      const query = search.trim().toLowerCase();
                      if (options.some((option) => option.value === search)) return options;
                      return options.filter((option) => `${option.value} ${machineName(state.discovery, option.value)}`.toLowerCase().includes(query));
                    }}
                    renderOption={({ option }) => (
                      <span className="server-option"><b>{machineName(state.discovery, option.value)}</b><small>{option.value}</small></span>
                    )}
                  />
                  {!samePorts(route) && (
                    <NumberField
                      required
                      min={1}
                      max={65535}
                      value={route.targetPort}
                      onChange={(e) =>
                        setRoute((r) => ({
                          ...r,
                          targetPort: Number(e.target.value),
                          source: null,
                        }))
                      }
                      label={'Host port'}
                    />
                  )}
                </div>
              </>
            )}
            {route.source && (
              <div className="selected-endpoint">
                <ServerIcon />
                <div>
                  <strong>{route.source.container}</strong>
                  <code>{destination(route)}</code>
                </div>
                {!selected && (
                  <span className="hint">Using saved endpoint · service unavailable</span>
                )}
              </div>
            )}
            {route.kind === 'http' && (
              <>
                <Switch
                  checked={route.upstreamTLS}
                  onChange={(e) => set('upstreamTLS', e.target.checked)}
                  label={'HTTPS backend'}
                  className="checkbox"
                />
                {route.upstreamTLS && (
                  <TextInput
                    required
                    value={route.upstreamServerName}
                    onChange={(e) => set('upstreamServerName', e.target.value)}
                    label={'Certificate hostname'}
                  />
                )}
              </>
            )}
          </>
        )}
        </Section>
      )}
      {!publishOnly && (editing || step === 2) && (
        <Section title="Public address" titled={editing}>
          {isWebsite(route) ? (
            <div className="field-pair">
              {state.domains.find((d) => d.name === domain)?.subdomains && (
                <TextInput
                  value={subdomain}
                  onChange={(e) => {
                    setSubdomainEdited(true);
                    setSubdomain(e.target.value.toLowerCase());
                  }}
                  pattern={'[a-zA-Z0-9\\-]*'}
                  placeholder="Leave empty for apex"
                  label={'Subdomain'}
                />
              )}
              <SelectField
                value={domain}
                required
                onChange={(e) => setDomain(e.target.value)}
                label={'Domain'}
              >
                <option value="">Choose domain</option>
                {state.domains.map((d) => (
                  <option key={d.name}>{d.name}</option>
                ))}
              </SelectField>
            </div>
          ) : (
            <>
              {state.policy.ingressIPs.length > 1 && (
                <SelectField
                  value={route.ingressIP}
                  onChange={(e) => set('ingressIP', e.target.value)}
                  label={'Ingress IP'}
                >
                  {state.policy.ingressIPs.map((ip) => (
                    <option key={ip}>{ip}</option>
                  ))}
                </SelectField>
              )}
              <TextInput
                required label="Ports" placeholder="12, 34, 56-78"
                value={route.ports}
                description="Separate ports and ranges with commas. Multiple ports forward to the same port numbers at the destination."
                onChange={(e) => set('ports', e.target.value)}
              />
            </>
          )}
          {['static', 'redirect'].includes(route.kind) && (
            <TextInput label="Path" required placeholder="/" value={route.path}
              description="Matches this directory and its subdirectories. Other paths keep their existing route, or return 404."
              onChange={(e) => set('path', e.target.value)} />
          )}
          <Disclosure
            className="route-options"
            defaultOpen={editing}
            title={route.kind === 'static' ? 'Access restrictions' : 'More options'}
          >
            <section className="option-group">
              <h3>Access</h3>
              <TagsInput
                label="Allowed networks"
                description="Leave empty for public access."
                value={cidrs.split(/[\s,]+/).filter(Boolean)}
                placeholder="100.64.0.0/10"
                onChange={(values) => setCIDRs(values.join('\n'))}
              />
            </section>
            {!['static', 'redirect'].includes(route.kind) && (
              <section className="option-group">
                <h3>Limits</h3>
                <div className="field-pair">
                  <NumberField
                    min={5}
                    max={86400}
                    value={route.timeout}
                    onChange={(e) => set('timeout', Number(e.target.value))}
                    label={'Timeout (seconds)'}
                  />
                  {route.kind === 'http' && (
                    <NumberField
                      min={1}
                      max={1024}
                      value={route.uploadMB}
                      onChange={(e) => set('uploadMB', Number(e.target.value))}
                      label={'Upload size (MB)'}
                    />
                  )}
                </div>
              </section>
            )}
            {route.kind === 'tcp' && (
              <section className="option-group">
                <h3>TCP options</h3>
                <Switch
                  checked={route.streamTLS}
                  onChange={(e) => set('streamTLS', e.target.checked)}
                  label={'Terminate TLS'}
                  className="checkbox"
                />
                {route.streamTLS && (
                  <SelectField
                    required
                    value={route.tlsDomain}
                    onChange={(e) => set('tlsDomain', e.target.value)}
                    label={'Certificate'}
                  >
                    <option value="">Choose certificate</option>
                    {state.domains.map((d) => (
                      <option key={d.name}>{d.name}</option>
                    ))}
                  </SelectField>
                )}
                <Switch
                  checked={route.proxyProtocol}
                  onChange={(e) => set('proxyProtocol', e.target.checked)}
                  label={'Send client address with PROXY protocol'}
                  className="checkbox"
                />
                <p className="hint">Enable only if the backend supports it.</p>
              </section>
            )}
          </Disclosure>
        </Section>
      )}
      {(publishOnly || (!editing && step === 3)) && (
        <>
          <Summary route={reviewed} />
          <p className="review-note">
            {publishOnly
              ? 'This opens public ingress.'
              : initial.published
                ? 'Changes apply to the live route.'
                : 'Saved disabled. Enable it from Routes when ready.'}
          </p>
          {!state.edge.available && (publishOnly || initial.published) && (
            <Alert className="notice error" color="red" variant="light">
              Edge unavailable
            </Alert>
          )}
        </>
      )}
    </Wizard>
  );
}
