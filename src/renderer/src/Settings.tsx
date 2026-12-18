import { useEffect, useState } from "react";
import type { AiJob, AiProvider, AiSettings, AppState } from "../../shared/types";
import { PROVIDER_LABEL } from "./AiPanel";
import { api } from "./api";
import { Icon } from "./ui";
import { num } from "./util";

export function Lock({ onState }: { onState: (s: AppState) => void }) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="lock">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          api.unlock(pass).then(
            (s) => {
              setBusy(false);
              if (s.locked) {
                setError("Wrong passphrase");
                setPass("");
              } else onState(s);
            },
            (err) => {
              setBusy(false);
              setError(String(err.message ?? err));
            },
          );
        }}
      >
        <h1>
          <Icon name="lock" /> Mbox Viewer
        </h1>
        <input className="input" type="password" autoFocus placeholder="Passphrase" value={pass} onChange={(e) => setPass(e.target.value)} />
        {error && <div style={{ color: "var(--danger)" }}>{error}</div>}
        <button className="btn primary" type="submit" disabled={busy || !pass} style={{ justifyContent: "center" }}>
          Unlock
        </button>
      </form>
    </div>
  );
}

export function Settings({
  state,
  onState,
  onClose,
  fail,
  ai,
  onAi,
}: {
  state: AppState;
  onState: (s: AppState) => void;
  onClose: () => void;
  fail: (e: unknown) => void;
  ai: AiSettings | null;
  onAi: (s: AiSettings) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = (fn: () => Promise<AppState>) => {
    setBusy(true);
    setError("");
    fn().then(
      (s) => {
        setBusy(false);
        setEditing(false);
        setA("");
        setB("");
        onState(s);
      },
      (e) => {
        setBusy(false);
        setError(String(e.message ?? e));
        fail(e);
      },
    );
  };

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog wide" role="dialog" aria-label="Settings">
        <h2>Settings</h2>

        <div className="field">
          <label>Theme</label>
          <div className="seg">
            {(["system", "light", "dark"] as const).map((t) => (
              <button key={t} className={state.theme === t ? "on" : ""} onClick={() => api.setTheme(t).then(onState, fail)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Index location</label>
          <span className="val" title={state.dataDir}>
            {state.dataDir}
          </span>
          <button className="btn" disabled={busy} onClick={() => run(api.chooseDataDir)}>
            Change…
          </button>
        </div>

        <div className="field" style={{ alignItems: "flex-start" }}>
          <label style={{ paddingTop: 5 }}>Encryption</label>
          {!editing ? (
            <>
              <span className="val" style={{ paddingTop: 5 }}>
                {state.encrypted ? "On" : "Off"}
              </span>
              <button className="btn" disabled={busy} onClick={() => setEditing(true)}>
                {state.encrypted ? "Change passphrase…" : "Set passphrase…"}
              </button>
              {state.encrypted && (
                <button className="btn danger" disabled={busy} onClick={() => run(() => api.setEncryption(""))}>
                  Turn off
                </button>
              )}
            </>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (a.length < 4) setError("Use at least 4 characters.");
                else if (a !== b) setError("The two entries do not match.");
                else run(() => api.setEncryption(a));
              }}
            >
              <input className="input" type="password" autoFocus placeholder="New passphrase" value={a} onChange={(e) => setA(e.target.value)} />
              <input className="input" type="password" placeholder="Repeat passphrase" value={b} onChange={(e) => setB(e.target.value)} />
              <div className="dim">A forgotten passphrase cannot be recovered. The mbox files themselves stay unencrypted.</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn primary" type="submit" disabled={busy}>
                  {busy ? "Encrypting…" : "Encrypt index"}
                </button>
                <button className="btn" type="button" disabled={busy} onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
        {error && <div className="err">{error}</div>}

        {ai && <AiSection ai={ai} onAi={onAi} fail={fail} />}

        <UpdateField version={state.version} />

        <div className="actions">
          <button className="btn" disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- AI

function AiSection({ ai, onAi, fail }: { ai: AiSettings; onAi: (s: AiSettings) => void; fail: (e: unknown) => void }) {
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cap, setCap] = useState(String(ai.cap));
  const [enrich, setEnrich] = useState<AiJob | null>(null);
  const p = ai.provider;
  const isApi = p === "claude-api" || p === "gemini";
  const hasKey = isApi && ai.hasKey[p];

  useEffect(() => {
    setError("");
    setReplacing(false);
    setKey("");
    setModels([]);
    if (p === "claude-code" || hasKey) api.aiModels(p).then(setModels, (e) => setError(String(e.message ?? e)));
  }, [p, hasKey]);

  useEffect(() => {
    const pick = (jobs: AiJob[]) => setEnrich(jobs.find((j) => j.kind === "enrich") ?? null);
    api.aiJobs().then(pick, () => {});
    return api.onAiEvent((ev) => {
      if (ev.type === "job" && ev.job.kind === "enrich") setEnrich(ev.job);
    });
  }, []);

  const set = (patch: Parameters<typeof api.aiSetSettings>[0]) => api.aiSetSettings(patch).then(onAi, fail);
  const saveKey = (value: string) => {
    if (!isApi) return;
    setBusy(true);
    setError("");
    api.aiSetKey(p, value).then(
      (r) => {
        setBusy(false);
        setKey("");
        setReplacing(false);
        setModels(r.models);
        onAi(r.settings);
      },
      (e) => {
        setBusy(false);
        setError(String(e.message ?? e));
      },
    );
  };
  const modelSelect = (purpose: "chatModel" | "scanModel") => {
    const value = ai[purpose][p] ?? "";
    const list = models.includes(value) || !value ? models : [value, ...models];
    return (
      <select className="input grow" value={value} onChange={(e) => set({ [purpose]: { [p]: e.target.value } })} disabled={!list.length}>
        {list.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    );
  };

  return (
    <>
      <h3>AI</h3>
      <div className="field">
        <label>Connection</label>
        <div className="seg">
          {(["off", "claude-code", "claude-api", "gemini"] as AiProvider[]).map((x) => (
            <button key={x} className={p === x ? "on" : ""} onClick={() => set({ provider: x })}>
              {PROVIDER_LABEL[x]}
            </button>
          ))}
        </div>
      </div>

      {p === "claude-code" && (
        <div className="field">
          <label>Claude Code</label>
          <span className="val">{ai.claudeCode ? `Version ${ai.claudeCode.version}` : <span style={{ color: "var(--danger)" }}>Not found</span>}</span>
          <button className="btn" onClick={() => api.aiRecheckClaude().then(onAi, fail)}>
            <Icon name="refresh" /> Check again
          </button>
        </div>
      )}

      {isApi && (
        <div className="field">
          <label>API key</label>
          {hasKey && !replacing ? (
            <>
              <span className="val">Saved</span>
              <button className="btn" onClick={() => setReplacing(true)}>
                Replace…
              </button>
              <button className="btn danger" disabled={busy} onClick={() => saveKey("")}>
                Remove
              </button>
            </>
          ) : (
            <form
              className="row-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (key.trim()) saveKey(key);
              }}
            >
              <input className="input grow" type="password" autoFocus={replacing} placeholder={p === "claude-api" ? "sk-ant-…" : "AIza…"} value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} />
              <button className="btn primary" type="submit" disabled={busy || !key.trim()}>
                {busy ? "Checking…" : "Save"}
              </button>
              {replacing && (
                <button className="btn" type="button" onClick={() => setReplacing(false)}>
                  Cancel
                </button>
              )}
            </form>
          )}
        </div>
      )}

      {(p === "claude-code" || hasKey) && (
        <>
          <div className="field">
            <label>Chat model</label>
            {modelSelect("chatModel")}
          </div>
          <div className="field">
            <label>Scan model</label>
            {modelSelect("scanModel")}
          </div>
        </>
      )}

      {isApi && (
        <div className="field">
          <label>Spending cap</label>
          <span>$</span>
          <input
            className="input"
            style={{ width: 90 }}
            inputMode="decimal"
            value={cap}
            onChange={(e) => setCap(e.target.value.replace(/[^\d.]/g, ""))}
            onBlur={() => set({ cap: Number(cap) || 0 })}
          />
          <span className="dim">per scan</span>
        </div>
      )}
      {error && <div className="err">{error}</div>}

      <div className="field">
        <label>Save files to</label>
        <span className="val" title={ai.saveDir}>
          {ai.saveDir}
        </span>
        <button className="btn" onClick={() => api.aiChooseSaveDir().then(onAi, fail)}>
          Change…
        </button>
      </div>

      <div className="field">
        <label>Contact details</label>
        <label className="check grow">
          <input type="checkbox" checked={ai.enrich} disabled={p === "off"} onChange={(e) => set({ enrich: e.target.checked })} />
          Read signatures with AI
        </label>
        {enrich && enrich.state !== "done" && enrich.state !== "stopped" && (
          <span className="dim">
            {num(enrich.done)} of {num(enrich.total)}
            {enrich.state === "paused" ? " · paused" : ""}
          </span>
        )}
        {enrich?.state === "done" && <span className="dim">{num(enrich.items)} found</span>}
      </div>

      <div className="field">
        <label>Claude desktop</label>
        {ai.connector.available ? (
          <>
            <span className="val">{ai.connector.installed ? "Added" : ""}</span>
            <button className="btn" onClick={() => api.aiConnector(!ai.connector.installed).then(onAi, fail)}>
              {ai.connector.installed ? "Remove" : "Add to Claude"}
            </button>
          </>
        ) : (
          <span className="val dim">{ai.connector.reason}</span>
        )}
      </div>
    </>
  );
}

function UpdateField({ version }: { version: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.checkUpdates>> | null>(null);
  const [error, setError] = useState("");
  const check = () => {
    setBusy(true);
    setError("");
    api.checkUpdates().then(
      (r) => {
        setBusy(false);
        setResult(r);
      },
      (e) => {
        setBusy(false);
        setError(String(e.message ?? e));
      },
    );
  };
  return (
    <div className="field">
      <label>Version</label>
      <span className="val">
        {version}
        {result && (result.newer ? <b style={{ color: "var(--accent)" }}> · {result.latest} available</b> : <span className="dim"> · up to date</span>)}
        {error && <span style={{ color: "var(--danger)" }}> · {error}</span>}
      </span>
      {result?.newer ? (
        <button className="btn primary" onClick={() => api.openExternal(result.url)}>
          <Icon name="download" /> Download {result.latest}
        </button>
      ) : (
        <button className="btn" disabled={busy} onClick={check}>
          {busy ? "Checking…" : "Check for updates"}
        </button>
      )}
    </div>
  );
}
