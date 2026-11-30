import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Download, FlaskConical, Hand, Power, Trash2, XCircle } from "lucide-react";
import {
  ATTEMPT_WINDOW_MS,
  clearLog,
  exportCSV,
  getRows,
  getSession,
  hasOpenAttempt,
  inDistractor,
  isExperimentOn,
  markAttempt,
  onExperimentChange,
  setExperimentOn,
  summarize,
  toggleDistractor,
  updateSession
} from "../lib/experiment";
import "./ExperimentPanel.css";

const pct = (value) => (value == null ? "–" : `${Math.round(value * 100)}%`);
const ms = (value) => (value == null ? "–" : `${Math.round(value)} ms`);
const num = (value, digits = 1) => (value == null ? "–" : value.toFixed(digits));

// Research tool: mark attempts and non-gesture periods, see live results, export a CSV.
const ExperimentPanel = ({ page, target }) => {
  const [, refresh] = useState(0);
  const [open, setOpen] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => onExperimentChange(() => refresh((n) => n + 1)), []);

  // Tick once a second while a non-gesture period runs, to show its length
  const running = inDistractor();
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  // Space bar = "Attempt", unless the researcher is typing in a field
  useEffect(() => {
    if (!isExperimentOn()) return undefined;
    const onKey = (event) => {
      if (event.code !== "Space" || event.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      event.preventDefault();
      markAttempt({ page, target });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, target]);

  const rows = getRows();
  const stats = summarize(rows);

  if (!isExperimentOn()) return null;

  const session = getSession();
  const lastResult = [...rows].reverse().find((r) => r.event === "attempt_result");
  const waiting = hasOpenAttempt();
  const label = target === "grab" ? "GRAB" : "DROP";

  const periodStart = running
    ? Date.parse([...rows].reverse().find((r) => r.event === "non_gesture_start")?.time || "") || now
    : null;

  const toggle = () => {
    setNow(Date.now());
    toggleDistractor();
  };

  return (
    <section className={`xp ${open ? "" : "closed"}`} aria-label="Experiment mode">
      <header className="xp-head">
        <span className="icon-tile sun">
          <FlaskConical />
        </span>
        <div>
          <h2>Experiment mode</h2>
          <p>
            <span className="xp-rec" /> Recording · {rows.length} rows
          </p>
        </div>
        <button type="button" className="xp-icon-btn" onClick={() => setOpen((v) => !v)} aria-label={open ? "Collapse" : "Expand"}>
          {open ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
        </button>
      </header>

      {open && (
        <>
          <div className="xp-fields">
            <label>
              Participant
              <input value={session.participant} onChange={(e) => updateSession({ participant: e.target.value })} />
            </label>
            <label>
              Lighting
              <select value={session.lighting} onChange={(e) => updateSession({ lighting: e.target.value })}>
                <option value="bright">Bright</option>
                <option value="normal">Normal</option>
                <option value="dim">Dim</option>
              </select>
            </label>
            <label>
              Distance
              <select value={session.distance} onChange={(e) => updateSession({ distance: e.target.value })}>
                <option value="30cm">30 cm</option>
                <option value="50cm">50 cm</option>
                <option value="1m">1 m</option>
                <option value="1.5m">1.5 m</option>
                <option value="2m">2 m</option>
              </select>
            </label>
            <label>
              Device
              <input value={session.device} onChange={(e) => updateSession({ device: e.target.value })} />
            </label>
          </div>

          <div className="xp-actions">
            <button
              type="button"
              className={`btn ${target === "grab" ? "btn-grab" : "btn-drop"} xp-attempt`}
              onClick={() => markAttempt({ page, target })}
              title={`Press just before the participant tries a ${label}. A ${label} within ${ATTEMPT_WINDOW_MS / 1000} s counts as success.`}
            >
              <Hand size={18} /> Attempt {label} <kbd>Space</kbd>
            </button>
            <button type="button" className={`btn ${running ? "btn-danger" : ""}`} onClick={toggle}>
              {running
                ? `Stop non-gesture (${Math.max(0, Math.round((now - periodStart) / 1000))} s)`
                : "Start non-gesture period"}
            </button>
          </div>

          <p className={`xp-status ${waiting ? "wait" : lastResult ? (Number(lastResult.success) ? "ok" : "bad") : ""}`}>
            {waiting ? (
              <>Attempt #{rows.filter((r) => r.event === "attempt").length}: waiting for {label}…</>
            ) : lastResult ? (
              Number(lastResult.success) ? (
                <>
                  <CheckCircle2 size={16} /> Attempt #{lastResult.attempt_id} detected in {lastResult.reaction_ms} ms
                </>
              ) : (
                <>
                  <XCircle size={16} /> Attempt #{lastResult.attempt_id} missed ({lastResult.reason})
                </>
              )
            ) : running ? (
              "Non-gesture period: any grab/drop now counts as a false trigger."
            ) : (
              "Press Attempt (or Space) right before each try."
            )}
          </p>

          <dl className="xp-stats">
            <div>
              <dt>Attempts</dt>
              <dd>{stats.attempts}</dd>
            </div>
            <div>
              <dt>Success</dt>
              <dd>{pct(stats.successRate)}</dd>
            </div>
            <div>
              <dt>Gesture time</dt>
              <dd>{ms(stats.meanGestureMs)}</dd>
            </div>
            <div>
              <dt>False triggers</dt>
              <dd>
                {stats.falseTriggers}
                <small> / {Math.round(stats.nonGestureSeconds)} s</small>
              </dd>
            </div>
            <div>
              <dt>Camera</dt>
              <dd>{stats.meanFps == null ? "–" : `${num(stats.meanFps, 0)} fps`}</dd>
            </div>
            <div>
              <dt>Transfers</dt>
              <dd>
                {stats.transfers}
                <small>{stats.meanMBps == null ? "" : ` · ${num(stats.meanMBps)} MB/s`}</small>
              </dd>
            </div>
          </dl>

          <div className="xp-footer">
            <button type="button" className="btn btn-trail btn-sm" onClick={exportCSV} disabled={!rows.length}>
              <Download size={16} /> Export CSV
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => window.confirm("Delete all recorded experiment data on this device? Export it first if you need it.") && clearLog()}
              disabled={!rows.length}
            >
              <Trash2 size={16} /> Clear
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExperimentOn(false)}>
              <Power size={16} /> Turn off
            </button>
          </div>
        </>
      )}
    </section>
  );
};

export default ExperimentPanel;
