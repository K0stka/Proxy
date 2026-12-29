import { TextInput } from '@mantine/core';
import React, { useState } from 'react';
import { api } from './api.js';
import { blankSite } from './routes.js';
import { SitePicker, Wizard } from './wizards.jsx';
import { useNavigation, useWizardField } from './navigation.js';
export default function FolderWizard({ initial, onClose, onSaved }) {
  const { step, setStep } = useNavigation();
  const [value, setValue] = useWizardField('folder', initial ?? blankSite(''));
  const [check, setCheck] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save() {
    setBusy(true);
    setError('');
    try {
      await api('/sites/config', {
        method: 'PUT',
        body: {
          ...value,
          ...(initial
            ? {
                previousDirectory: initial.directory,
              }
            : {}),
        },
      });
      await onSaved('Folder saved');
    } catch (e) {
      if ([400, 409].includes(e.status)) setStep(0);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Wizard
      title={initial ? 'Edit folder' : 'Add folder'}
      steps={['Folder', 'Review']}
      step={step}
      onStep={setStep}
      onClose={onClose}
      busy={busy}
      onSubmit={save}
      onValidate={() =>
        api('/validate', {
          method: 'POST',
          body: {
            kind: 'folder',
            value,
            previousDirectory: initial?.directory,
          },
        })
      }
      submitLabel="Save folder"
      error={error}
      canContinue={step > 0 || (Boolean(check) && check.directory === value.directory)}
    >
      {step === 0 ? (
        <>
          <TextInput
            required
            value={value.directory}
            onChange={(e) =>
              setValue((v) => ({
                ...v,
                directory: e.target.value,
              }))
            }
            placeholder="websites/portfolio (no leading or trailing /)"
            label={'Path inside /sites'}
          />
          <SitePicker
            value={value}
            onChange={setValue}
            onStatus={setCheck}
            editRules
            fixedDirectory
          />
        </>
      ) : (
        <>
          <dl className="review-list">
            <div>
              <dt>Path</dt>
              <dd>/sites/{value.directory}</dd>
            </div>
            <div>
              <dt>Only expose</dt>
              <dd>{value.include.join(', ') || 'All files'}</dd>
            </div>
            <div>
              <dt>Hide</dt>
              <dd>{value.exclude.join(', ') || 'None'}</dd>
            </div>
            <div>
              <dt>Files exposed</dt>
              <dd>{check?.count}</dd>
            </div>
          </dl>
          <p className="review-note">Updates every route using this folder.</p>
        </>
      )}
    </Wizard>
  );
}
