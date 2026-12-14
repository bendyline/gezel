import type { ModelServerFlavor } from '@bendyline/gezel';
import type {
  ModelServerTestResult,
  ModelServerView,
  ModelServersResponse,
} from '@bendyline/gezel-client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { SettingCheck, SettingField, SettingsSection } from '../components/SettingsSection.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';

/**
 * Settings → Model servers: OpenAI-compatible servers on the person's network
 * (LM Studio, vLLM, llama.cpp's server). Gezel keeps the conversation and runs
 * its own tools; only the model runs there.
 *
 * Nothing is probed on open: a server is tested when the person presses Test,
 * and the last result is shown until then. A self-signed certificate is shown
 * for the person to check and trust before any key is sent.
 */

const STAGE_NAMES: Record<string, string> = {
  reach: 'Reach',
  certificate: 'Certificate',
  'api-root': 'Address',
  key: 'Key',
  models: 'Models',
  'server-type': 'Server type',
  turn: 'Short reply',
  'context-size': 'Context size',
};

function restrictHint(restricted: boolean): string {
  return restricted
    ? 'Gezel treats this server like a cloud AI. Data from connections kept on this computer, camera pictures, photo locations and private memories are not sent to it, and night work on it waits for your OK.'
    : 'Gezel treats this server like this computer. Data from connections kept on this computer, camera pictures and photo locations can be sent to it. Leave this on unless the server is yours and no one else can read what it receives.';
}

function lastTestLine(server: ModelServerView): string {
  const probe = server.probe;
  if (!probe) return 'Not tested yet.';
  const when = new Date(probe.at).toLocaleString();
  const failed = probe.stages.find((stage) => !stage.ok);
  if (failed) return `Tested ${when}: ${failed.detail}`;
  const count = probe.modelIds?.length ?? 0;
  return `Tested ${when}: ${count} model${count === 1 ? '' : 's'} found.`;
}

function TestResult({
  result,
  flavor,
  flavors,
  onTrustCertificate,
  onUseAddress,
  onUseFlavor,
}: {
  result: ModelServerTestResult;
  flavor: ModelServerFlavor;
  flavors: ModelServersResponse['flavors'];
  onTrustCertificate: (fingerprint: string) => void;
  onUseAddress: (url: string) => void;
  onUseFlavor: (flavor: ModelServerFlavor) => void;
}) {
  const suggested = result.probe.suggestedFlavor;
  const suggestedLabel = flavors.find((f) => f.id === suggested)?.label;
  return (
    <div className="gz-model-server-test" aria-live="polite">
      <ul className="gz-model-server-stages">
        {result.probe.stages.map((stage) => (
          <li key={stage.id} data-ok={stage.ok}>
            <strong>{STAGE_NAMES[stage.id] ?? stage.id}:</strong> {stage.detail}
          </li>
        ))}
      </ul>
      {result.needsCertificateConfirmation && result.certificate && (
        <div className="gz-setting-panel">
          <p>
            This server uses a certificate no authority vouches for. Check that this fingerprint
            matches the one the server itself shows, then trust it. Gezel will trust only this
            certificate for this server, and sends nothing to it until you do.
          </p>
          <p className="gz-setting-hint">
            {result.certificate.subject ? `Issued to ${result.certificate.subject}. ` : ''}
            {result.certificate.validTo ? `Valid until ${result.certificate.validTo}.` : ''}
          </p>
          <code className="gz-model-server-fingerprint">{result.certificate.fingerprint256}</code>
          <div className="gz-setting-row">
            <button
              type="button"
              onClick={() => onTrustCertificate(result.certificate!.fingerprint256)}
            >
              Trust this certificate
            </button>
          </div>
        </div>
      )}
      {result.suggestedBaseUrl && (
        <p className="gz-setting-hint">
          <button
            type="button"
            className="gz-link-button"
            onClick={() => onUseAddress(result.suggestedBaseUrl!)}
          >
            Use {result.suggestedBaseUrl}
          </button>
        </p>
      )}
      {suggested && suggested !== flavor && suggestedLabel && (
        <p className="gz-setting-hint">
          It looks like a {suggestedLabel}.{' '}
          <button type="button" className="gz-link-button" onClick={() => onUseFlavor(suggested)}>
            Set the server type to {suggestedLabel}
          </button>
        </p>
      )}
    </div>
  );
}

function ServerForm({
  server,
  flavors,
  onSaved,
  onCancel,
}: {
  server?: ModelServerView;
  flavors: ModelServersResponse['flavors'];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(server?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? '');
  const [flavor, setFlavor] = useState<ModelServerFlavor>(server?.flavor ?? 'generic');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [confirmed, setConfirmed] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<ModelServerTestResult | null>(null);
  const [busy, setBusy] = useState<'testing' | 'saving' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const addressChanged = server !== undefined && baseUrl.trim() !== server.baseUrl;

  const runTest = useCallback(
    async (overrides: { baseUrl?: string; confirmCertificate?: string } = {}) => {
      setBusy('testing');
      setError(null);
      try {
        const address = (overrides.baseUrl ?? baseUrl).trim();
        const fingerprint = overrides.confirmCertificate ?? confirmed;
        const savedAddress = server && address === server.baseUrl;
        const next = savedAddress
          ? await api.testModelServer(server.id, {
              ...(apiKey ? { apiKey } : {}),
              ...(fingerprint ? { confirmCertificate: fingerprint } : {}),
            })
          : await api.testModelServerDraft({
              baseUrl: address,
              flavor,
              ...(name.trim() ? { name: name.trim() } : {}),
              ...(apiKey ? { apiKey } : {}),
              ...(fingerprint ? { confirmCertificate: fingerprint } : {}),
            });
        setResult(next);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [apiKey, baseUrl, confirmed, flavor, name, server],
  );

  const save = useCallback(async () => {
    setBusy('saving');
    setError(null);
    try {
      const body = {
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        flavor,
        ...(apiKey ? { apiKey } : clearKey ? { apiKey: null } : {}),
        ...(confirmed ? { confirmCertificate: confirmed } : {}),
      };
      if (server) await api.updateModelServer(server.id, body);
      else await api.addModelServer(body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [apiKey, baseUrl, clearKey, confirmed, flavor, name, onSaved, server]);

  const idPrefix = `model-server-${server?.id ?? 'new'}`;
  return (
    <div className="gz-setting-panel gz-setting-stack">
      <SettingField label="Name" controlId={`${idPrefix}-name`}>
        <input
          id={`${idPrefix}-name`}
          type="text"
          placeholder="Studio desktop"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </SettingField>
      <SettingField
        label="Address"
        controlId={`${idPrefix}-address`}
        className="gz-setting-fill"
        hint={
          addressChanged && server?.hasKey
            ? 'This points at a different server, so enter its API key again (or clear the key).'
            : 'The address of its API, usually ending in /v1, such as http://192.168.1.20:1234/v1.'
        }
      >
        <input
          id={`${idPrefix}-address`}
          type="url"
          placeholder="http://192.168.1.20:1234/v1"
          value={baseUrl}
          onChange={(e) => {
            setBaseUrl(e.target.value);
            setConfirmed(undefined);
            setResult(null);
          }}
        />
      </SettingField>
      <fieldset className="gz-setting">
        <legend>Server type</legend>
        <div
          className="gz-tray"
          role="radiogroup"
          onKeyDown={onRadioKeyDown}
          aria-label="Server type"
        >
          {flavors.map((option) => (
            <button
              key={option.id}
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
              role="radio"
              aria-checked={flavor === option.id}
              tabIndex={flavor === option.id ? 0 : -1}
              className={`gz-key${flavor === option.id ? ' gz-key-active' : ''}`}
              onClick={() => setFlavor(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="gz-setting-hint">
          Decides which settings Gezel sends with each request. When unsure, keep "Any
          OpenAI-compatible server"; Test suggests a type when it recognizes the server.
        </p>
      </fieldset>
      <SettingField
        label="API key"
        controlId={`${idPrefix}-key`}
        hint={
          server?.hasKey && !clearKey ? (
            <>
              A key is saved for this server.{' '}
              <button type="button" className="gz-link-button" onClick={() => setClearKey(true)}>
                Clear it
              </button>
            </>
          ) : clearKey ? (
            'The saved key will be removed when you save.'
          ) : (
            'Sent as a bearer token, only to this address. Leave it empty if the server needs none.'
          )
        }
      >
        <input
          id={`${idPrefix}-key`}
          type="password"
          autoComplete="off"
          placeholder={server?.hasKey ? 'Replace key…' : 'Optional'}
          value={apiKey}
          onChange={(e) => {
            setApiKey(e.target.value);
            setClearKey(false);
          }}
        />
      </SettingField>
      {result && (
        <TestResult
          result={result}
          flavor={flavor}
          flavors={flavors}
          onTrustCertificate={(fingerprint) => {
            setConfirmed(fingerprint);
            void runTest({ confirmCertificate: fingerprint });
          }}
          onUseAddress={(url) => {
            setBaseUrl(url);
            void runTest({ baseUrl: url });
          }}
          onUseFlavor={setFlavor}
        />
      )}
      {error && <p className="gz-setting-hint gz-setting-error">{error}</p>}
      <div className="gz-setting-row">
        <button
          type="button"
          onClick={() => void runTest()}
          disabled={busy !== null || !baseUrl.trim()}
        >
          {busy === 'testing' ? 'Testing…' : 'Test'}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy !== null || !name.trim() || !baseUrl.trim()}
        >
          {busy === 'saving' ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy !== null}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Where a server model's settings come from, as one line under it. */
function settingsFromLine(source: { name: string } | null | undefined): string {
  return source
    ? `Uses Gezel's settings for ${source.name}.`
    : "Gezel has no settings for this model, so the server's defaults decide its sampling and how long a reply may be.";
}

function ModelRow({
  server,
  modelId,
  onSaved,
}: {
  server: ModelServerView;
  modelId: string;
  onSaved: () => void;
}) {
  const settings = server.models?.[modelId];
  const [draft, setDraft] = useState(settings?.contextWindow ? String(settings.contextWindow) : '');
  useEffect(() => {
    setDraft(settings?.contextWindow ? String(settings.contextWindow) : '');
  }, [settings?.contextWindow]);
  const source =
    settings?.contextWindowSource === 'overflow'
      ? 'learned when the server refused a longer prompt'
      : settings?.contextWindowSource === 'test'
        ? 'found by Test'
        : settings?.contextWindowSource === 'server'
          ? 'reported by the server'
          : settings?.contextWindow
            ? 'set by you'
            : 'assumed until you set it or the server says';
  const [pressed, setPressed] = useState<'turn' | 'context' | null>(null);
  const [finding, setFinding] = useState<string | null>(null);
  const press = async (which: 'turn' | 'context') => {
    setPressed(which);
    setFinding(null);
    try {
      const result =
        which === 'turn'
          ? await api.testModelServerTurn(server.id, modelId)
          : await api.findModelServerContextSize(server.id, modelId);
      setFinding(result.stage.detail);
      if (result.contextWindow) onSaved();
    } catch (err) {
      setFinding((err as Error).message);
    } finally {
      setPressed(null);
    }
  };
  const save = async () => {
    const trimmed = draft.trim();
    const tokens = trimmed ? Number.parseInt(trimmed, 10) : undefined;
    if (trimmed && (!Number.isFinite(tokens) || (tokens ?? 0) <= 0)) return;
    await api.updateModelServer(server.id, {
      models: {
        [modelId]: tokens
          ? { contextWindow: tokens, contextWindowSource: 'person' }
          : { contextWindow: null, contextWindowSource: null },
      },
    });
    onSaved();
  };
  const reportedImages = server.probe?.imageModelIds?.includes(modelId) === true;
  const takesImages = settings?.images ?? reportedImages;
  const imagesSource =
    settings?.images !== undefined
      ? 'set by you'
      : reportedImages
        ? 'the server says it does'
        : 'off unless the server says it does';
  const setImages = async (next: boolean) => {
    // Matching what the server reports goes back to following it.
    await api.updateModelServer(server.id, {
      models: { [modelId]: { images: next === reportedImages ? null : next } },
    });
    onSaved();
  };
  return (
    <li>
      <code>{modelId}</code>
      <span className="gz-setting-inline">
        {' '}
        context{' '}
        <input
          type="number"
          min={1}
          aria-label={`Context size of ${modelId} in tokens`}
          placeholder="16384"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
          }}
        />{' '}
        tokens, {source}
      </span>{' '}
      <label className="gz-setting-inline">
        <input
          type="checkbox"
          checked={takesImages}
          aria-label={`Send ${modelId} images`}
          onChange={(e) => void setImages(e.target.checked)}
        />{' '}
        takes images, {imagesSource}
      </label>{' '}
      <button
        type="button"
        className="gz-link-button"
        disabled={pressed !== null}
        onClick={() => void press('turn')}
      >
        {pressed === 'turn' ? 'Trying…' : 'Try a short reply'}
      </button>
      {server.canFindContextSize && (
        <>
          {' · '}
          <button
            type="button"
            className="gz-link-button"
            disabled={pressed !== null}
            onClick={() => void press('context')}
          >
            {pressed === 'context' ? 'Finding…' : 'Find context size'}
          </button>
        </>
      )}
      {server.modelSettingsFrom && modelId in server.modelSettingsFrom && (
        <p className="gz-setting-hint">{settingsFromLine(server.modelSettingsFrom[modelId])}</p>
      )}
      {pressed === 'turn' && (
        <p className="gz-setting-hint">
          This runs the model once. A model the server has not loaded yet can take a minute.
        </p>
      )}
      {finding && (
        <p className="gz-setting-hint" aria-live="polite">
          {finding}
        </p>
      )}
    </li>
  );
}

function ServerRow({
  server,
  flavors,
  onEdit,
  onChanged,
}: {
  server: ModelServerView;
  flavors: ModelServersResponse['flavors'];
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [result, setResult] = useState<ModelServerTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flavorLabel = flavors.find((f) => f.id === server.flavor)?.label ?? server.flavor;
  const modelIds = Array.from(
    new Set([...(server.probe?.modelIds ?? []), ...Object.keys(server.models ?? {})]),
  );

  const test = async (confirmCertificate?: string) => {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await api.testModelServer(server.id, confirmCertificate ? { confirmCertificate } : {}),
      );
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const trust = async (fingerprint: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.updateModelServer(server.id, { confirmCertificate: fingerprint });
      setResult(await api.testModelServer(server.id));
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (
      !window.confirm(
        `Remove ${server.name}? Crew members set to its models will need another model.`,
      )
    ) {
      return;
    }
    await api.removeModelServer(server.id);
    onChanged();
  };

  const setRestricted = async (restricted: boolean) => {
    setError(null);
    try {
      await api.updateModelServer(server.id, { restrictPersonalData: restricted });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="gz-setting-panel gz-setting-stack">
      <div>
        <strong>{server.name}</strong> · {flavorLabel} · <code>{server.baseUrl}</code>
        <p className="gz-setting-hint">{lastTestLine(server)}</p>
        {!server.allowedBySecurityLevel && (
          <p className="gz-setting-hint">
            Your security level keeps chats on this computer, so this server can't be used until you
            raise it in Security & compliance.
          </p>
        )}
      </div>
      <SettingCheck
        label="Restrict personal or cloud data from being sent to this server"
        hint={restrictHint(server.restrictsPersonalData)}
        checked={server.restrictsPersonalData}
        onChange={(next) => void setRestricted(next)}
      />
      {modelIds.length > 0 && (
        <SettingField
          label="Models"
          hint="A context size the server does not report is assumed small, so long conversations are summarized early. Set the size the server was started with."
        >
          <ul className="gz-model-server-models">
            {modelIds.map((modelId) => (
              <ModelRow key={modelId} server={server} modelId={modelId} onSaved={onChanged} />
            ))}
          </ul>
        </SettingField>
      )}
      {result && (
        <TestResult
          result={result}
          flavor={server.flavor}
          flavors={flavors}
          onTrustCertificate={(fingerprint) => void trust(fingerprint)}
          onUseAddress={() => onEdit()}
          onUseFlavor={(flavor) =>
            void api
              .updateModelServer(server.id, { flavor })
              .then(onChanged, (err: Error) => setError(err.message))
          }
        />
      )}
      {error && <p className="gz-setting-hint gz-setting-error">{error}</p>}
      <div className="gz-setting-row">
        <button type="button" onClick={() => void test()} disabled={busy}>
          {busy ? 'Testing…' : 'Test'}
        </button>
        <button type="button" onClick={onEdit} disabled={busy}>
          Edit
        </button>
        <button type="button" onClick={() => void remove()} disabled={busy}>
          Remove
        </button>
      </div>
    </div>
  );
}

export function ModelServersSettings({ onOpenDefaults }: { onOpenDefaults?: () => void }) {
  const [data, setData] = useState<ModelServersResponse | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.listModelServers());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const servers = data?.servers ?? [];
  const flavors = data?.flavors ?? [];
  return (
    <SettingsSection
      id="settings-model-servers"
      title="Model servers"
      hint="Servers that run AI models for you, such as LM Studio, vLLM or llama.cpp's server, on this computer or another one on your network. Your conversations and tools stay here; only the model runs on the server."
      actions={
        editing !== 'new' ? (
          <button type="button" onClick={() => setEditing('new')}>
            Add server
          </button>
        ) : undefined
      }
    >
      {error && <p className="gz-setting-hint gz-setting-error">{error}</p>}
      {data && servers.length === 0 && editing !== 'new' && (
        <p className="gz-setting-hint">
          No model servers yet. Add one with its address and, if it needs one, its API key.
        </p>
      )}
      {editing === 'new' && (
        <ServerForm
          flavors={flavors}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {servers.map((server) =>
        editing === server.id ? (
          <ServerForm
            key={server.id}
            server={server}
            flavors={flavors}
            onSaved={() => {
              setEditing(null);
              void load();
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <ServerRow
            key={server.id}
            server={server}
            flavors={flavors}
            onEdit={() => setEditing(server.id)}
            onChanged={() => void load()}
          />
        ),
      )}
      {servers.length > 0 && onOpenDefaults && (
        <p className="gz-setting-hint">
          To use a server, choose Model server as the default in{' '}
          <button type="button" className="gz-link-button" onClick={onOpenDefaults}>
            Artificial intelligence
          </button>
          , or pick one of its models in a crew member's settings.
        </p>
      )}
    </SettingsSection>
  );
}
