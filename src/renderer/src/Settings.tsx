import { useState } from "react";
import type { AppState } from "../../shared/types";
import { api } from "./api";
import { Icon } from "./ui";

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

export function Settings({ state, onState, onClose, fail }: { state: AppState; onState: (s: AppState) => void; onClose: () => void; fail: (e: unknown) => void }) {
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
      <div className="dialog" role="dialog" aria-label="Settings">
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

        <div className="field">
          <label>Version</label>
          <span className="val">{state.version}</span>
        </div>

        <div className="actions">
          <button className="btn" disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
