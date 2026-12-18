import { useCallback, useEffect, useRef, useState } from "react";
import type { AiChat, AiJob, AiMessage, AiProvider, AiSettings } from "../../shared/types";
import { api } from "./api";
import { Markdown } from "./Markdown";
import { Icon, Menu } from "./ui";
import { num, revealLabel, shortDate } from "./util";

export type PanelMode = "collapsed" | "open" | "expanded";

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  off: "Off",
  "claude-code": "Claude subscription",
  "claude-api": "Claude API",
  gemini: "Gemini",
};

interface Props {
  mode: PanelMode;
  onMode: (m: PanelMode) => void;
  width: number;
  settings: AiSettings | null;
  onSettings: () => void;
  onOpenMessage: (id: number) => void;
  notify: (t: string, error?: boolean) => void;
  fail: (e: unknown) => void;
}

const money = (n: number) => (n < 0.01 && n > 0 ? "<$0.01" : `$${n.toFixed(n < 10 ? 2 : 0)}`);

export function AiPanel({ mode, onMode, width, settings, onSettings, onOpenMessage, notify, fail }: Props) {
  const [chatId, setChatId] = useState<number | null>(null);
  const [chat, setChat] = useState<AiChat | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [jobs, setJobs] = useState<Record<number, AiJob>>({});
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState(false);
  const [chats, setChats] = useState<AiChat[]>([]);
  const [chatSearch, setChatSearch] = useState("");
  const [renaming, setRenaming] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const current = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const load = useCallback(
    (id: number | null) => {
      current.current = id;
      setChatId(id);
      setHistory(false);
      if (id == null) {
        setChat(null);
        setMessages([]);
        setJobs({});
        setBusy(false);
        return;
      }
      api.aiChat(id).then((r) => {
        if (current.current !== id) return;
        setChat(r.chat);
        setMessages(r.messages);
        setJobs(Object.fromEntries(r.jobs.map((j) => [j.id, j])));
        setBusy(r.busy);
        stick.current = true;
      }, fail);
    },
    [fail],
  );

  const loadChats = useCallback(() => api.aiChats(chatSearch).then(setChats, fail), [chatSearch, fail]);

  useEffect(() => {
    if (!history) return;
    const t = setTimeout(loadChats, 200);
    return () => clearTimeout(t);
  }, [history, loadChats]);

  useEffect(
    () =>
      api.onAiEvent((ev) => {
        if (ev.type === "message" && ev.chatId === current.current) setMessages((m) => (m.some((x) => x.id === ev.message.id) ? m : [...m, ev.message]));
        else if (ev.type === "busy" && ev.chatId === current.current) setBusy(ev.busy);
        else if (ev.type === "job" && ev.job.chatId === current.current) setJobs((j) => ({ ...j, [ev.job.id]: ev.job }));
        else if (ev.type === "chats") {
          if (history) loadChats();
          if (current.current) api.aiChat(current.current).then((r) => current.current === r.chat.id && setChat(r.chat), () => {});
        }
      }),
    [history, loadChats],
  );

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, jobs, busy]);

  useEffect(() => {
    if (mode !== "collapsed") setTimeout(() => box.current?.focus(), 0);
  }, [mode]);

  const send = () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    stick.current = true;
    const was = chatId;
    if (was != null) setBusy(true);
    api.aiSend(was, text).then((id) => {
      if (was == null) load(id);
    }, (e) => {
      setBusy(false);
      setInput(text);
      fail(e);
    });
  };

  const jobAction = (id: number, action: "start" | "pause" | "continue" | "stop") => api.aiJobAction(id, action).then((j) => setJobs((m) => ({ ...m, [j.id]: j })), fail);

  if (mode === "collapsed") {
    return (
      <div className="ai-strip">
        <button className="icon-btn" title="Ask AI" onClick={() => onMode("open")}>
          <Icon name="sparkle" />
        </button>
      </div>
    );
  }

  const provider: AiProvider = chat?.provider ?? settings?.provider ?? "off";
  const off = !settings || (settings.provider === "off" && !chat);
  const handlers = { onMessage: onOpenMessage, onExternal: (u: string) => api.openExternal(u) };

  return (
    <div className={"ai-panel" + (mode === "expanded" ? " expanded" : "")} style={mode === "open" ? { width } : undefined}>
      <div className="toolbar ai-head">
        <Icon name="sparkle" />
        <span className="ai-title" title={chat?.title}>
          {history ? "Conversations" : (chat?.title ?? "New conversation")}
        </span>
        {provider !== "off" && !history && <span className="chip">{PROVIDER_LABEL[provider]}</span>}
        <button className={"icon-btn" + (history ? " on" : "")} title="Conversations" onClick={() => setHistory(!history)}>
          <Icon name="history" />
        </button>
        <button className="icon-btn" title="New conversation" onClick={() => load(null)}>
          <Icon name="plus" />
        </button>
        <button className="icon-btn" title={mode === "expanded" ? "Restore" : "Expand"} onClick={() => onMode(mode === "expanded" ? "open" : "expanded")}>
          <Icon name={mode === "expanded" ? "collapse" : "expand"} />
        </button>
        <button className="icon-btn" title="Close panel" onClick={() => onMode("collapsed")}>
          <Icon name="panelRight" />
        </button>
      </div>

      {history ? (
        <>
          <div className="toolbar">
            <div className="search">
              <Icon name="search" />
              <input className="input" autoFocus placeholder="Search conversations" spellCheck={false} value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} />
            </div>
          </div>
          <div className="ai-chats">
            {chats.map((c) => (
              <div key={c.id} className={"ai-chat-row" + (c.id === chatId ? " sel" : "")} onClick={() => renaming !== c.id && load(c.id)}>
                {renaming === c.id ? (
                  <form
                    className="grow"
                    onSubmit={(e) => {
                      e.preventDefault();
                      api.aiRename(c.id, renameText).then(() => (setRenaming(null), loadChats()), fail);
                    }}
                  >
                    <input className="input" autoFocus value={renameText} onChange={(e) => setRenameText(e.target.value)} onBlur={() => setRenaming(null)} onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} />
                  </form>
                ) : (
                  <>
                    <span className="grow">{c.title}</span>
                    <span className="dim">{shortDate(c.updated)}</span>
                  </>
                )}
                <Menu align="right" button={(open, toggle) => <button className={"icon-btn" + (open ? " on" : "")} onClick={toggle}><Icon name="more" /></button>}>
                  {(close) => (
                    <>
                      <button onClick={() => (close(), setRenaming(c.id), setRenameText(c.title))}>Rename</button>
                      <button
                        onClick={() => {
                          close();
                          api.aiDelete(c.id).then(() => {
                            if (c.id === chatId) load(null);
                            loadChats();
                          }, fail);
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </Menu>
              </div>
            ))}
            {!chats.length && (
              <div className="empty">
                <Icon name="history" />
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div
            className="ai-scroll"
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {messages.map((m) => (
              <MessageItem key={m.id} m={m} job={m.role === "job" ? jobs[Number(m.meta?.jobId)] : undefined} handlers={handlers} onJob={jobAction} notify={notify} fail={fail} />
            ))}
            {busy && (
              <div className="ai-step working">
                <span className="dots">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            )}
            {off && (
              <div className="empty">
                <Icon name="sparkle" />
                <button className="btn primary" onClick={onSettings}>
                  Choose a connection
                </button>
              </div>
            )}
          </div>
          <div className="ai-input">
            <textarea
              ref={box}
              className="input"
              rows={Math.min(8, Math.max(2, input.split("\n").length))}
              placeholder="Ask about your mail"
              spellCheck
              value={input}
              disabled={off}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            {busy ? (
              <button className="btn" title="Stop" onClick={() => chatId != null && api.aiStop(chatId).catch(fail)}>
                <Icon name="stop" />
              </button>
            ) : (
              <button className="btn primary" title="Send" disabled={!input.trim() || off} onClick={send}>
                <Icon name="send" />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function MessageItem({
  m,
  job,
  handlers,
  onJob,
  notify,
  fail,
}: {
  m: AiMessage;
  job?: AiJob;
  handlers: { onMessage: (id: number) => void; onExternal: (u: string) => void };
  onJob: (id: number, a: "start" | "pause" | "continue" | "stop") => void;
  notify: (t: string) => void;
  fail: (e: unknown) => void;
}) {
  switch (m.role) {
    case "user":
      return <div className="ai-user">{m.text}</div>;
    case "assistant":
      return (
        <div className="ai-answer">
          <Markdown text={m.text} handlers={handlers} />
        </div>
      );
    case "step":
      return (
        <div className="ai-step" title={String(m.meta?.detail ?? "")}>
          <Icon name="chevron" />
          <span>{m.text}</span>
        </div>
      );
    case "file": {
      const p = String(m.meta?.path ?? "");
      return (
        <div className="ai-file">
          <button className="att" onClick={() => api.aiOpenFile(p).catch(fail)} title={p}>
            <Icon name="file" />
            <span>{m.text}</span>
          </button>
          <button className="icon-btn" title={revealLabel} onClick={() => api.aiOpenFile(p, true).catch(fail)}>
            <Icon name="folderOpen" />
          </button>
        </div>
      );
    }
    case "job":
      return job ? <JobCard job={job} onJob={onJob} notify={notify} fail={fail} /> : null;
    case "error":
      return <div className="ai-error">{m.text}</div>;
    default:
      return null;
  }
}

function pauseText(j: AiJob): string {
  switch (j.pauseReason) {
    case "limit":
      return j.resumeAt ? `Plan limit reached · continues at ${new Date(j.resumeAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Plan limit reached";
    case "cap":
      return `Spending cap reached · ${money(j.cost)}`;
    case "error":
      return j.error ?? "Stopped by an error";
    case "connection":
      return "Connection not available";
    case "closed":
      return "Paused when the app closed";
    default:
      return "Paused";
  }
}

export function JobCard({ job: j, onJob, notify, fail }: { job: AiJob; onJob: (id: number, a: "start" | "pause" | "continue" | "stop") => void; notify: (t: string) => void; fail: (e: unknown) => void }) {
  const api_ = j.provider === "claude-api" || j.provider === "gemini";
  const pct = j.total ? Math.min(100, (j.done / j.total) * 100) : 0;
  return (
    <div className={"ai-job " + j.state}>
      <div className="ai-job-top">
        <Icon name="search" />
        <b className="grow">{j.title}</b>
        <span className="dim">{PROVIDER_LABEL[j.provider]}</span>
      </div>
      {j.query && <div className="ai-job-q">{j.query}</div>}
      <div className="ai-job-stats">
        <span>
          {j.state === "waiting" ? `${num(j.total)} messages` : `${num(j.done)} of ${num(j.total)} messages`} · {num(j.items)} found
        </span>
        {api_ && <span>{j.state === "waiting" ? (j.estimate != null ? `about ${money(j.estimate)}` : "") : money(j.cost)}</span>}
      </div>
      {(j.state === "running" || j.state === "paused") && (
        <div className="bar">
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
      {j.state === "paused" && <div className={"ai-job-note" + (j.pauseReason === "error" ? " err" : "")}>{pauseText(j)}</div>}
      <div className="ai-job-actions">
        {j.state === "waiting" && (
          <>
            <button className="btn primary" onClick={() => onJob(j.id, "start")}>
              <Icon name="play" /> Start
            </button>
            <button className="btn" onClick={() => onJob(j.id, "stop")}>
              Cancel
            </button>
          </>
        )}
        {j.state === "running" && (
          <>
            <button className="btn" onClick={() => onJob(j.id, "pause")}>
              <Icon name="pause" /> Pause
            </button>
            <button className="btn" onClick={() => onJob(j.id, "stop")}>
              Stop
            </button>
          </>
        )}
        {j.state === "paused" && (
          <>
            <button className="btn primary" onClick={() => onJob(j.id, "continue")}>
              <Icon name="play" /> Continue
            </button>
            <button className="btn" onClick={() => onJob(j.id, "stop")}>
              Stop
            </button>
          </>
        )}
        {j.items > 0 && j.kind === "scan" && (
          <button className="btn" onClick={() => api.aiJobCsv(j.id).then((p) => notify(`Saved ${p}`), fail)}>
            <Icon name="export" /> CSV
          </button>
        )}
        {j.state === "stopped" && <span className="dim">Stopped</span>}
      </div>
    </div>
  );
}
