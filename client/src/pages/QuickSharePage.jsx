import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import QRCode from "qrcode";
import {
  ArrowDownToLine,
  Check,
  Clock,
  Copy,
  Download,
  FileUp,
  FolderUp,
  KeyRound,
  Link2,
  Loader2,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
  Zap
} from "lucide-react";

import "./Transfer.css";
import "./QuickShare.css";
import NavBar from "../components/NavBar";
import SiteFooter from "../components/SiteFooter";
import GestureDetector from "../components/GestureDetector";
import FileCard from "../components/FileCard";
import BrandMark from "../components/BrandMark";
import { errorMessage, wakeServer } from "../lib/api";
import { formatSize, saveBlob, sha256Hex, zipFolder } from "../lib/files";
import { markBusy } from "../lib/appUpdate";
import {
  CODE_LENGTH,
  DEFAULT_LIMITS,
  cleanCode,
  createShare,
  downloadShare,
  findShare,
  quickConfig,
  shareLink,
  stopShare,
  timeLeft
} from "../lib/quick";

const speedText = (loaded, total, started) => {
  const seconds = Math.max(0.001, (performance.now() - started) / 1000);
  const perSecond = loaded / seconds;
  const left = perSecond && total ? Math.max(0, Math.round((total - loaded) / perSecond)) : null;
  return `${formatSize(perSecond)}/s${left !== null ? ` · ${left < 60 ? `${left}s` : `${Math.round(left / 60)} min`} left` : ""}`;
};

// Big, easy-to-read code: K7M P2Q
const CodeDisplay = ({ code }) => (
  <div className="qs-code" aria-label={`Code ${code.split("").join(" ")}`}>
    {code.split("").map((char, index) => (
      <span key={index} className={index === 3 ? "gap" : ""}>
        {char}
      </span>
    ))}
  </div>
);

const QuickSharePage = ({ user, onLogout }) => {
  const { code: codeFromLink } = useParams();
  const navigate = useNavigate();
  const [mode, setMode] = useState(codeFromLink ? "receive" : "send");
  const [limits, setLimits] = useState(DEFAULT_LIMITS);

  useEffect(() => {
    wakeServer();
    quickConfig()
      .then(setLimits)
      .catch(() => {});
  }, []);

  // ---------- send ----------
  const [selected, setSelected] = useState(null); // { file, isFolder, folderName, count }
  const [sendPhase, setSendPhase] = useState("idle"); // idle | preparing | uploading | shared | error
  const [sendMessage, setSendMessage] = useState("");
  const [sendProgress, setSendProgress] = useState({ ratio: 0, text: "" });
  const [shared, setShared] = useState(null); // { share, deleteKey, qr }
  const [copied, setCopied] = useState(null);
  const hashJob = useRef(null);
  const uploadAbort = useRef(null);

  const resetSend = () => {
    uploadAbort.current?.abort();
    setSendPhase("idle");
    setSendMessage("");
    setSendProgress({ ratio: 0, text: "" });
    setShared(null);
  };

  const choose = (file, extra = {}) => {
    if (file.size > limits.maxFileBytes) {
      setSelected(null);
      setSendPhase("error");
      setSendMessage(
        `${file.name} is ${formatSize(file.size)}. Quick Share takes up to ${formatSize(limits.maxFileBytes)}. ` +
          "Sign in to send bigger files (up to 4 GB)."
      );
      return;
    }
    setSelected({ file, isFolder: false, ...extra });
    hashJob.current = { file, promise: sha256Hex(file).catch(() => null) };
  };

  const pickFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    resetSend();
    choose(file);
  };

  const pickFolder = async (event) => {
    const files = event.target.files;
    if (!files?.length) return;
    resetSend();
    setSendPhase("preparing");
    setSendMessage("Zipping folder…");
    try {
      const zipped = await zipFolder(files, (ratio) => setSendProgress({ ratio, text: "" }));
      event.target.value = "";
      setSendPhase("idle");
      setSendMessage("");
      if (zipped) choose(zipped.file, { isFolder: true, folderName: zipped.folderName, count: zipped.count });
    } catch (error) {
      setSendPhase("error");
      setSendMessage(errorMessage(error, "Could not zip that folder"));
    }
  };

  const startShare = useCallback(async () => {
    if (!selected || sendPhase !== "idle") return;
    setSendPhase("uploading");
    setSendMessage("Getting your code…");
    const release = markBusy();
    uploadAbort.current = new AbortController();
    try {
      const sha256 = hashJob.current?.file === selected.file ? await hashJob.current.promise : null;
      const started = performance.now();
      const data = await createShare({
        file: selected.file,
        sha256,
        isFolder: selected.isFolder,
        signal: uploadAbort.current.signal,
        onProgress: (event) => {
          if (!event.total) return;
          setSendMessage("Uploading…");
          setSendProgress({ ratio: event.loaded / event.total, text: speedText(event.loaded, event.total, started) });
        }
      });
      const link = shareLink(data.share.code);
      const qr = await QRCode.toDataURL(link, { margin: 1, width: 220, color: { dark: "#0b0d22", light: "#ffffff" } }).catch(
        () => null
      );
      setShared({ ...data, link, qr });
      setSendPhase("shared");
      setSendMessage("");
    } catch (error) {
      if (error?.name === "CanceledError") return;
      setSendPhase("error");
      setSendMessage(errorMessage(error, "Could not share the file"));
    } finally {
      release();
    }
  }, [selected, sendPhase]);

  const copy = async (what, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      window.prompt("Copy this:", text);
    }
  };

  const nativeShare = async () => {
    if (!shared) return;
    try {
      await navigator.share({
        title: "DropIt Quick Share",
        text: `Get "${shared.share.originalName}" on DropIt with code ${shared.share.code}`,
        url: shared.link
      });
    } catch {
      // cancelled by the user
    }
  };

  const stopSharing = async () => {
    if (!shared) return;
    try {
      await stopShare(shared.share.code, shared.deleteKey);
    } catch {
      // already gone; nothing to do
    }
    setShared(null);
    setSelected(null);
    setSendPhase("idle");
    setSendMessage("Sharing stopped. The file was deleted from the server.");
  };

  // ---------- receive ----------
  const initialCode = cleanCode(codeFromLink || "");
  const [codeInput, setCodeInput] = useState(initialCode);
  // idle | checking | found | missing
  const [lookup, setLookup] = useState(() => ({ state: initialCode.length === CODE_LENGTH ? "checking" : "idle" }));
  const [recvPhase, setRecvPhase] = useState("idle"); // idle | downloading | verifying | done | error
  const [recvMessage, setRecvMessage] = useState("");
  const [recvProgress, setRecvProgress] = useState({ ratio: 0, text: "" });
  const [received, setReceived] = useState(null);
  const lookupSeq = useRef(0);

  // Only the newest lookup may update the screen (the code can change while one is running)
  const fetchShare = useCallback((code) => {
    const seq = ++lookupSeq.current;
    findShare(code)
      .then((share) => seq === lookupSeq.current && setLookup({ state: "found", share }))
      .catch(
        (error) => seq === lookupSeq.current && setLookup({ state: "missing", message: errorMessage(error, "Code not found") })
      );
  }, []);

  // Opened from a shared link (/quick/K7MP2Q): look the code up once
  useEffect(() => {
    if (initialCode.length === CODE_LENGTH) fetchShare(initialCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onCodeChange = (value) => {
    const code = cleanCode(value);
    setCodeInput(code);
    setRecvPhase("idle");
    setReceived(null);
    if (code.length < CODE_LENGTH) {
      lookupSeq.current += 1; // ignore any lookup still running
      setLookup({ state: "idle" });
      return;
    }
    setLookup({ state: "checking" });
    fetchShare(code);
  };

  const startDownload = useCallback(async () => {
    if (lookup.state !== "found" || recvPhase === "downloading" || recvPhase === "verifying") return;
    const { share } = lookup;
    setRecvPhase("downloading");
    setRecvMessage(`Downloading ${share.originalName}…`);
    const release = markBusy();
    try {
      const started = performance.now();
      const response = await downloadShare(share.code, {
        onProgress: (event) => {
          const total = event.total || share.size;
          setRecvProgress({ ratio: total ? event.loaded / total : 0, text: speedText(event.loaded, total, started) });
        }
      });
      const blob = new Blob([response.data], { type: share.mimeType || "application/octet-stream" });
      setRecvPhase("verifying");
      setRecvMessage("Checking the SHA-256 fingerprint…");
      const localHash = await sha256Hex(blob);
      const integrity = !localHash || !share.sha256 ? "skipped" : localHash === share.sha256 ? "verified" : "mismatch";
      saveBlob(blob, share.originalName);
      setReceived({ blob, integrity, name: share.originalName });
      setRecvPhase("done");
      setRecvMessage(`${share.originalName} saved to your downloads`);
    } catch (error) {
      setRecvPhase("error");
      setRecvMessage(errorMessage(error, "Download failed"));
    } finally {
      release();
    }
  }, [lookup, recvPhase]);

  // ---------- gestures ----------
  const handleGesture = useCallback(
    (type) => {
      if (mode === "send" && type === "grab") startShare();
      if (mode === "receive" && type === "drop") startDownload();
    },
    [mode, startShare, startDownload]
  );

  const switchMode = (next) => {
    setMode(next);
    if (next === "send" && codeFromLink) navigate("/quick", { replace: true });
  };

  const sendArmed = mode === "send" && Boolean(selected) && sendPhase === "idle";
  const recvArmed = mode === "receive" && lookup.state === "found" && ["idle", "done", "error"].includes(recvPhase);
  const sendBusy = ["preparing", "uploading"].includes(sendPhase);
  const recvBusy = ["downloading", "verifying"].includes(recvPhase);

  return (
    <>
      {user ? (
        <NavBar user={user} onLogout={onLogout} />
      ) : (
        <header className="landing-bar">
          <Link to="/" className="landing-brand qs-brand" aria-label="DropIt home">
            <BrandMark size={46} />
            <span>DropIt</span>
          </Link>
          <div className="landing-bar-actions">
            <Link to="/" className="btn btn-ghost">
              Sign in
            </Link>
          </div>
        </header>
      )}

      <main className="app-page">
        <div className="page-head">
          <span className="icon-tile sky">
            <Zap />
          </span>
          <div>
            <h1>Quick Share</h1>
            <p>
              No account needed. Share a file with a {CODE_LENGTH}-letter code; it is deleted after {limits.keepHours}{" "}
              hours.
            </p>
          </div>
        </div>

        <div className="qs-tabs segmented" role="tablist" aria-label="Quick Share mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "send"}
            className={mode === "send" ? "active grab" : ""}
            onClick={() => switchMode("send")}
          >
            <Send size={17} /> Send
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "receive"}
            className={mode === "receive" ? "active drop" : ""}
            onClick={() => switchMode("receive")}
          >
            <KeyRound size={17} /> Receive with code
          </button>
        </div>

        <div className="app-grid">
          <div>
            {mode === "send" ? (
              <section className="card">
                {sendPhase !== "shared" && (
                  <div className="card-section">
                    <h2 className="card-title">
                      <span className="step-badge">1</span> Pick what to share
                    </h2>
                    {!selected ? (
                      <div className="pickers">
                        <label className="picker">
                          <span className="icon-tile grab">
                            <FileUp />
                          </span>
                          <strong>Choose file</strong>
                          <span className="muted">Up to {formatSize(limits.maxFileBytes)}</span>
                          <input type="file" onChange={pickFile} disabled={sendBusy} aria-label="Choose a file to share" />
                        </label>
                        <label className="picker folder">
                          <span className="icon-tile sun">
                            <FolderUp />
                          </span>
                          <strong>Choose folder</strong>
                          <span className="muted">Zipped for you</span>
                          <input
                            type="file"
                            webkitdirectory=""
                            directory=""
                            multiple
                            onChange={pickFolder}
                            disabled={sendBusy}
                            aria-label="Choose a folder to share"
                          />
                        </label>
                      </div>
                    ) : (
                      <FileCard
                        name={selected.isFolder ? `${selected.folderName}/` : selected.file.name}
                        size={selected.file.size}
                        mimeType={selected.file.type}
                        isFolder={selected.isFolder}
                        note={selected.isFolder ? `${selected.count} files, shared as ${selected.file.name}` : null}
                        badge={
                          !sendBusy ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                setSelected(null);
                                resetSend();
                              }}
                            >
                              <X size={16} /> Change
                            </button>
                          ) : null
                        }
                      />
                    )}
                  </div>
                )}

                {sendPhase !== "shared" && (
                  <div className="card-section">
                    <h2 className="card-title">
                      <span className="step-badge">2</span> GRAB it to get a code
                    </h2>
                    <p className="muted qs-tight">
                      Open your hand, then close it into a fist in front of the camera. Or use the button.
                    </p>
                  </div>
                )}

                {["preparing", "uploading"].includes(sendPhase) && (
                  <div className="status">
                    <div className="status-head">
                      <span>{sendMessage}</span>
                    </div>
                    <div className="progress">
                      <div style={{ width: `${Math.round(sendProgress.ratio * 100)}%` }} />
                    </div>
                    {sendPhase === "uploading" && (
                      <div className="progress-meta">
                        <span>{Math.round(sendProgress.ratio * 100)}%</span>
                        <span>{sendProgress.text}</span>
                      </div>
                    )}
                    {sendPhase === "uploading" && (
                      <div className="actions">
                        <button type="button" className="btn btn-danger btn-sm" onClick={resetSend}>
                          <X size={16} /> Stop
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {sendPhase === "shared" && shared && (
                  <div className="card-section qs-result">
                    <p className="qs-result-title">
                      <Check size={18} /> Shared! Give this code to the receiver
                    </p>
                    <CodeDisplay code={shared.share.code} />
                    <div className="qs-result-actions">
                      <button type="button" className="btn" onClick={() => copy("code", shared.share.code)}>
                        {copied === "code" ? <Check size={17} /> : <Copy size={17} />}
                        {copied === "code" ? "Copied" : "Copy code"}
                      </button>
                      <button type="button" className="btn" onClick={() => copy("link", shared.link)}>
                        {copied === "link" ? <Check size={17} /> : <Link2 size={17} />}
                        {copied === "link" ? "Copied" : "Copy link"}
                      </button>
                      {typeof navigator.share === "function" && (
                        <button type="button" className="btn" onClick={nativeShare}>
                          <Share2 size={17} /> Share
                        </button>
                      )}
                    </div>
                    <div className="qs-share-box">
                      {shared.qr && <img src={shared.qr} alt="QR code that opens the download link" className="qs-qr" />}
                      <div>
                        <FileCard
                          name={shared.share.originalName}
                          size={shared.share.size}
                          mimeType={shared.share.mimeType}
                          isFolder={shared.share.isFolder}
                        />
                        <p className="muted qs-meta">
                          <Clock size={15} /> Deleted {timeLeft(shared.share.expiresAt)}. Anyone with the code can
                          download it until then.
                        </p>
                        <p className="muted qs-meta">Scan the QR with a phone camera to open the link.</p>
                      </div>
                    </div>
                    <div className="actions">
                      <button
                        type="button"
                        className="btn btn-grab"
                        onClick={() => {
                          setSelected(null);
                          resetSend();
                        }}
                      >
                        <FileUp size={17} /> Share another
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" onClick={stopSharing}>
                        <Trash2 size={16} /> Stop sharing
                      </button>
                    </div>
                  </div>
                )}

                {sendPhase === "error" && sendMessage && (
                  <div className="status error" role="alert">
                    {sendMessage}
                  </div>
                )}
                {sendPhase === "idle" && sendMessage && <p className="muted">{sendMessage}</p>}

                <div className="actions">
                  {selected && sendPhase === "idle" && (
                    <button type="button" className="btn btn-grab btn-big" onClick={startShare}>
                      <Send size={18} /> Get a code without gesture
                    </button>
                  )}
                  {sendPhase === "error" && (
                    <button type="button" className="btn" onClick={resetSend}>
                      OK
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="card">
                <div className="card-section">
                  <label className="card-title" htmlFor="quick-code">
                    <span className="step-badge">1</span> Enter the code
                  </label>
                  <div className="field-input qs-code-input">
                    <KeyRound size={20} />
                    <input
                      id="quick-code"
                      type="text"
                      value={codeInput}
                      onChange={(event) => onCodeChange(event.target.value)}
                      placeholder="K7MP2Q"
                      maxLength={CODE_LENGTH + 4}
                      autoComplete="off"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      inputMode="text"
                      disabled={recvBusy}
                    />
                    {lookup.state === "checking" && <Loader2 size={18} className="spin" />}
                    {lookup.state === "found" && <Check size={18} color="var(--ok)" />}
                    {lookup.state === "missing" && <Search size={18} color="var(--bad)" />}
                  </div>
                  <p className={`receiver-status ${lookup.state === "missing" ? "missing" : ""}`} aria-live="polite">
                    {lookup.state === "missing" && lookup.message}
                    {lookup.state === "idle" && codeInput.length > 0 && `${CODE_LENGTH - codeInput.length} more`}
                  </p>
                </div>

                {lookup.state === "found" && (
                  <div className="card-section">
                    <h2 className="card-title">
                      <span className="step-badge">2</span> DROP to download
                    </h2>
                    <FileCard
                      name={lookup.share.originalName}
                      size={lookup.share.size}
                      mimeType={lookup.share.mimeType}
                      isFolder={lookup.share.isFolder}
                      note={`Available until it is deleted ${timeLeft(lookup.share.expiresAt)}`}
                    />
                    <p className="muted qs-tight">Make a fist, then open your hand in front of the camera. Or use the button.</p>
                  </div>
                )}

                {recvBusy && (
                  <div className="status">
                    <div className="status-head">
                      <span>{recvMessage}</span>
                    </div>
                    <div className={`progress ${recvPhase === "verifying" ? "indeterminate drop" : ""}`}>
                      <div style={recvPhase === "verifying" ? undefined : { width: `${Math.round(recvProgress.ratio * 100)}%` }} />
                    </div>
                    {recvPhase === "downloading" && (
                      <div className="progress-meta">
                        <span>{Math.round(recvProgress.ratio * 100)}%</span>
                        <span>{recvProgress.text}</span>
                      </div>
                    )}
                  </div>
                )}

                {recvPhase === "done" && received && (
                  <div className="status success">
                    <div className="status-head">
                      <span className={`icon-tile ${received.integrity === "mismatch" ? "grab" : "leaf"}`}>
                        {received.integrity === "mismatch" ? <ShieldAlert /> : <ShieldCheck />}
                      </span>
                      <span>{recvMessage}</span>
                    </div>
                    <p className="muted">
                      {received.integrity === "verified" && "Verified: the SHA-256 fingerprint matches the sender's file."}
                      {received.integrity === "mismatch" && "Check FAILED: the file changed on the way. Download it again."}
                      {received.integrity === "skipped" && "Fingerprint not checked on this device."}
                    </p>
                    <div className="actions">
                      <button type="button" className="btn btn-sm" onClick={() => saveBlob(received.blob, received.name)}>
                        <Download size={16} /> Save again
                      </button>
                    </div>
                  </div>
                )}

                {recvPhase === "error" && (
                  <div className="status error" role="alert">
                    {recvMessage}
                  </div>
                )}

                <div className="actions">
                  {lookup.state === "found" && !recvBusy && recvPhase !== "done" && (
                    <button type="button" className="btn btn-drop btn-big" onClick={startDownload}>
                      <ArrowDownToLine size={18} /> Download without gesture
                    </button>
                  )}
                </div>
              </section>
            )}

            {!user && (
              <div className="qs-signup">
                <span className="icon-tile trail">
                  <UserPlus />
                </span>
                <div>
                  <strong>Want bigger files and a history?</strong>
                  <p className="muted">
                    With a free account you can send up to 4 GB straight to a friend's username, and see everything
                    you sent.
                  </p>
                </div>
                <Link to="/" className="btn btn-trail">
                  Create a free account
                </Link>
              </div>
            )}
          </div>

          <div className="camera-column">
            <GestureDetector
              key={mode}
              onEvent={handleGesture}
              armed={mode === "send" ? sendArmed : recvArmed}
              target={mode === "send" ? "grab" : "drop"}
              hint={mode === "send" ? "GRAB = open hand, then close it into a fist" : "DROP = fist, then open your hand"}
              armedText={
                mode === "send"
                  ? "Ready. Open your hand, then close it into a fist to get a code."
                  : "Ready. Make a fist, then open your hand to download."
              }
              idleText={
                mode === "send"
                  ? sendPhase === "shared"
                    ? "Shared. Pick another file to share again."
                    : "Pick a file or folder first. The grab turns on after that."
                  : lookup.state === "found"
                    ? "Busy downloading."
                    : "Enter the code first. The drop turns on after that."
              }
            />
          </div>
        </div>
      </main>

      <SiteFooter />
    </>
  );
};

export default QuickSharePage;
