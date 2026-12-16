import { useEffect, useRef, useState } from "react";
import AnnotationCanvas, {
  LESIONS,
} from "./AnnotationCanvas";

import type { CanvasApi } from "./AnnotationCanvas";
import { saveCollection, openCollection, exportCollection, decodeMasks, validateImage } from "./projectStorage";
import type { DatasetImage } from "./projectStorage";
import Login from "./Login";
import "./App.css";

const TOOLS = [
  "Brush",
  "Eraser",
  "Pan",
];

// ============================================================
// ANNOTATION WORKSPACE
// ============================================================

function Annotator({ onLogout }: { onLogout: () => void }) {
  const [image, setImage] =
    useState<File | null>(null);

  const [items, setItems] = useState<DatasetImage[]>([]);
  const [activeId, setActiveId] = useState("");
  const lock = useRef(false);
  const canvasApi = useRef<CanvasApi | null>(null);
  const [initialMasks, setInitialMasks] = useState<Record<string, HTMLImageElement> | null>(null);
  const [busy, setBusy] = useState(false);
  const [download, setDownload] = useState<{url: string; name: string; file: File} | null>(null);
  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [imageUrl, setImageUrl] = useState("");
  const [dimensions, setDimensions] = useState("");

  const [lesion, setLesion] = useState("MA");
  const [tool, setTool] = useState("Brush");

  const [brushSize, setBrushSize] = useState(8);
  const [opacity, setOpacity] = useState(60);
  const [zoom, setZoom] = useState(100);

  const [brightness, setBrightness] =
    useState(100);

  const [contrast, setContrast] =
    useState(100);

  const [connected, setConnected] =
    useState(false);

  const [loggingOut, setLoggingOut] =
    useState(false);

  const [visibleLayers, setVisibleLayers] =
    useState<Record<string, boolean>>({
      MA: true,
      HE: true,
      EX: true,
      SE: true,
    });

  // ============================================================
  // BACKEND CONNECTION
  // ============================================================

  useEffect(() => {
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) {
          throw new Error("Backend unavailable");
        }

        setConnected(true);
      })
      .catch(() => setConnected(false));
  }, []);

  // ============================================================
  // IMAGE LOADING
  // ============================================================

  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);

  async function capture() {
    if (!activeId) return items;
    if (!canvasApi.current || !dimensions) throw new Error("Wait for the image to load.");
    const masks = await canvasApi.current.snapshot();
    return items.map(item => item.id === activeId ? {...item,masks} : item);
  }
  async function activate(item: DatasetImage) {
    const masks = await decodeMasks(item.masks);
    setInitialMasks(masks);
    setImage(item.image);
    setImageUrl(URL.createObjectURL(item.image));
    setActiveId(item.id);
    setDimensions("");
    setVisibleLayers({MA:true,HE:true,EX:true,SE:true});
    resetView();
  }
  async function switchImage(id: string) {
    if (lock.current || id === activeId) return;
    lock.current = true; setBusy(true); setDownload(null);
    try {
      const next = await capture();
      const item = next.find(item => item.id === id);
      if (!item) throw new Error("Image not found.");
      await activate(item); setItems(next);
    } catch (error) { window.alert(String(error)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function addImages(files: File[]) {
    if (!files.length || lock.current) return;
    lock.current = true; setBusy(true); setDownload(null);
    try {
      if (items.length + files.length > 200) throw new Error("Maximum 200 images per project.");
      const added: DatasetImage[] = [];
      for (const image of files) { await validateImage(image); added.push({id:crypto.randomUUID(),image,masks:null}); }
      if (!activeId) await activate(added[0]);
      setItems(previous => [...previous,...added]);
    } catch (error) { window.alert(String(error)); }
    finally { lock.current = false; setBusy(false); }
  }

  // ============================================================
  // LOGOUT
  // ============================================================

  async function handleSave(dataset = false) {
    if (!image || lock.current) return;
    if (dataset && !window.confirm("Export all images? Empty masks may be unreviewed. Verify all lesion categories before using this dataset for training.")) return;
    lock.current = true; setBusy(true); setDownload(null);
    try {
      const next = await capture(); setItems(next);
      const result = await (dataset ? exportCollection(next) : saveCollection(next));
      setDownload({url:URL.createObjectURL(result.blob),name:result.name,file:new File([result.blob],result.name,{type:"application/zip"})});
    } catch (error) { window.alert(String(error)); }
    finally { lock.current = false; setBusy(false); }
  }

  async function handleShare() {
    if (!download) return;
    const data = { files: [download.file] };
    if (!navigator.share || !navigator.canShare?.(data)) {
      window.alert("File sharing is not supported by this browser. Try the download link instead.");
      return;
    }
    try {
      await navigator.share(data);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        window.alert("Unable to share ZIP: " + String(error));
      }
    }
  }

  async function handleOpen(file: File) {
    if (lock.current || (image && !window.confirm("Replace the current project? Save your work first."))) return;
    lock.current = true; setBusy(true);
    try {
      const next = await openCollection(file);
      await activate(next[0]); setItems(next); setDownload(null);
    } catch (error) { window.alert(String(error)); }
    finally { lock.current = false; setBusy(false); }
  }

  async function handleLogout() {
    if (loggingOut) return;

    if (
      image &&
      !window.confirm(
        "Logging out will discard unsaved annotations. Continue?"
      )
    ) {
      return;
    }

    setLoggingOut(true);

    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });

      if (!response.ok) {
        throw new Error("Logout failed");
      }

      onLogout();

    } catch {
      window.alert(
        "Unable to log out. Please try again."
      );

    } finally {
      setLoggingOut(false);
    }
  }

  // ============================================================
  // IMAGE AND LAYER CONTROLS
  // ============================================================

  function resetView() {
    setZoom(100);
    setBrightness(100);
    setContrast(100);
  }

  function toggleLayer(id: string) {
    setVisibleLayers((previous) => ({
      ...previous,
      [id]: !previous[id],
    }));
  }

  function selectLesion(id: string) {
    setLesion(id);

    setVisibleLayers((previous) => ({
      ...previous,
      [id]: true,
    }));
  }

  // ============================================================
  // KEYBOARD SHORTCUTS
  // ============================================================

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement;

      if (
        target?.matches(
          "input, textarea, select, [contenteditable]"
        )
      ) {
        return;
      }

      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }

      const key = event.key.toLowerCase();

      switch (key) {
        case "b":
          setTool("Brush");
          break;

        case "e":
          setTool("Eraser");
          break;

        case "p":
          setTool("Pan");
          break;

        case "[":
          setBrushSize((previous) =>
            Math.max(1, previous - 1)
          );
          break;

        case "]":
          setBrushSize((previous) =>
            Math.min(100, previous + 1)
          );
          break;

        case "1":
          selectLesion("MA");
          break;

        case "2":
          selectLesion("HE");
          break;

        case "3":
          selectLesion("EX");
          break;

        case "4":
          selectLesion("SE");
          break;

        case "h":
          toggleLayer(lesion);
          break;

        case "r":
          resetView();
          break;

        default:
          return;
      }

      event.preventDefault();
    }

    window.addEventListener(
      "keydown",
      handleKeyDown
    );

    return () => {
      window.removeEventListener(
        "keydown",
        handleKeyDown
      );
    };
  }, [lesion]);

  // ============================================================
  // APPLICATION INTERFACE
  // ============================================================

  return (
    <div className="app">

      {/* HEADER */}

      <header className="header">
        <div>
          <h1>PRISM Annotator</h1>
          <p>Retinal Lesion Annotation Studio</p>
        </div>

        <div className="header-actions">

          <span
            className={
              connected ? "online" : "offline"
            }
          >
            ●{" "}
            {connected
              ? "Backend Connected"
              : "Backend Offline"}
          </span>

          <label className="upload-button">
            Add Images
            <input type="file" accept="image/jpeg,image/png" multiple hidden disabled={busy}
              onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void addImages(files); }} />
          </label>

          <label className="upload-button">
            Open Project
            <input type="file" accept=".zip,application/zip" hidden disabled={busy}
              onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void handleOpen(file); }} />
          </label>
          <button className="logout-button" disabled={!image || busy || !dimensions} onClick={() => void handleSave()}>
            {busy ? "Working..." : "Save Project"}
          </button>
          {download && !busy && (
            <>
              <a className="upload-button" href={download.url} download={download.name}>{download.name.endsWith("_Dataset.zip") ? "Download Dataset ZIP" : "Download Project ZIP"}</a>
              <button className="logout-button" onClick={handleShare}>Share / Save to Files</button>
            </>
          )}
          <button
            className="logout-button"
            onClick={handleLogout}
            disabled={loggingOut || busy}
          >
            {loggingOut ? "Logging Out..." : "Log Out"}
          </button>

        </div>
      </header>

      {/* MAIN WORKSPACE */}

      <div className="layout-controls">
        <button aria-expanded={leftOpen} onClick={() => setLeftOpen(v => !v)}>
          {leftOpen ? "Hide Tools" : "Show Tools"}
        </button>
        <div className="quick-lesions" aria-label="Quick lesion selection">
          {LESIONS.map(item => (
            <button key={item.id} title={item.name}
              aria-pressed={lesion === item.id}
              className={lesion === item.id ? "selected" : ""}
              style={{ color: item.color }}
              onClick={() => selectLesion(item.id)}>{item.id}</button>
          ))}
        </div>
        <button onClick={() => {
          const open = !leftOpen && !rightOpen;
          setLeftOpen(open);
          setRightOpen(open);
        }}>{leftOpen || rightOpen ? "Focus Mode" : "Restore Panels"}</button>
        <button aria-expanded={rightOpen} onClick={() => setRightOpen(v => !v)}>
          {rightOpen ? "Hide Layers" : "Show Layers"}
        </button>
      </div>
      {items.length > 0 && <div className="dataset-nav">
        <button disabled={busy || !dimensions || items[0].id === activeId} onClick={() => void switchImage(items[items.findIndex(item => item.id === activeId)-1].id)}>Previous</button>
        <select aria-label="Dataset image" value={activeId} disabled={busy || !dimensions} onChange={event => void switchImage(event.target.value)}>
          {items.map((item,i) => <option key={item.id} value={item.id}>{i+1}. {item.image.name}</option>)}
        </select>
        <span>{items.findIndex(item => item.id === activeId)+1} / {items.length}</span>
        <button disabled={busy || !dimensions || items[items.length-1].id === activeId} onClick={() => void switchImage(items[items.findIndex(item => item.id === activeId)+1].id)}>Next</button>
        <button disabled={busy || !dimensions} onClick={() => void handleSave(true)}>Export Dataset</button>
      </div>}
      <main className={`workspace ${leftOpen ? "" : "left-collapsed"} ${rightOpen ? "" : "right-collapsed"}`}>

        {/* LEFT SIDEBAR */}

        <aside className="sidebar" hidden={!leftOpen}>
          <h2>Annotation Tools</h2>

          <div className="tool-list">
            {TOOLS.map((item) => (
              <button
                key={item}
                className={
                  tool === item ? "selected" : ""
                }
                onClick={() => setTool(item)}
              >
                <span>{item}</span>

                <span className="shortcut-key">
                  {item[0]}
                </span>
              </button>
            ))}
          </div>

          <hr />

          <h2>Tool Settings</h2>

          <label>
            Brush Size: {brushSize} px

            <input
              type="range"
              min="1"
              max="100"
              value={brushSize}
              onChange={(e) =>
                setBrushSize(Number(e.target.value))
              }
            />
          </label>

          <label>
            Mask Opacity: {opacity}%

            <input
              type="range"
              min="0"
              max="100"
              value={opacity}
              onChange={(e) =>
                setOpacity(Number(e.target.value))
              }
            />
          </label>

          <hr />

          <h2>Image Settings</h2>

          <label>
            Zoom: {Math.round(zoom)}%

            <input
              type="range"
              min="25"
              max="800"
              value={zoom}
              onChange={(e) =>
                setZoom(Number(e.target.value))
              }
            />
          </label>

          <label>
            Brightness: {brightness}%

            <input
              type="range"
              min="25"
              max="200"
              value={brightness}
              onChange={(e) =>
                setBrightness(Number(e.target.value))
              }
            />
          </label>

          <label>
            Contrast: {contrast}%

            <input
              type="range"
              min="25"
              max="200"
              value={contrast}
              onChange={(e) =>
                setContrast(Number(e.target.value))
              }
            />
          </label>

          <button onClick={resetView}>
            Reset View
          </button>
        </aside>

        {/* IMAGE VIEWER */}

        <section className="viewer">
          {imageUrl ? (
            <AnnotationCanvas
              key={imageUrl}
              imageUrl={imageUrl}
              initialMasks={initialMasks}
              locked={busy}
              onEdit={() => setDownload(null)}
              canvasApi={canvasApi}
              lesion={lesion}
              tool={tool}
              brushSize={brushSize}
              opacity={opacity}
              zoom={zoom}
              brightness={brightness}
              contrast={contrast}
              visibleLayers={visibleLayers}
              onDimensions={setDimensions}
              onZoomChange={setZoom}
            />
          ) : (
            <div className="empty-viewer">
              <h2>No Retinal Image Loaded</h2>

              <p>
                Upload a fundus image to begin annotation.
              </p>

              <p>
                Supported formats: JPEG and PNG
              </p>
            </div>
          )}
        </section>

        {/* RIGHT SIDEBAR */}

        <aside className="sidebar right-sidebar" hidden={!rightOpen}>
          <h2>Lesion Layers</h2>

          {LESIONS.map((item, index) => (
            <div
              className="layer-row"
              key={item.id}
            >
              <button
                className={`lesion-button ${
                  lesion === item.id
                    ? "selected"
                    : ""
                }`}
                onClick={() =>
                  selectLesion(item.id)
                }
              >
                <span
                  className="lesion-color"
                  style={{
                    backgroundColor: item.color,
                  }}
                />

                <div>
                  <strong>{item.name}</strong>
                  <small>{item.id}</small>
                </div>

                <span className="shortcut-key">
                  {index + 1}
                </span>
              </button>

              <button
                className="visibility-button"
                title={
                  visibleLayers[item.id]
                    ? "Hide layer"
                    : "Show layer"
                }
                aria-label={
                  `${visibleLayers[item.id]
                    ? "Hide"
                    : "Show"} ${item.name}`
                }
                onClick={() =>
                  toggleLayer(item.id)
                }
              >
                {visibleLayers[item.id]
                  ? "👁"
                  : "—"}
              </button>
            </div>
          ))}

          <hr />

          <h2>Annotation Status</h2>

          <p>Active lesion: {lesion}</p>
          <p>Active tool: {tool}</p>

          {!visibleLayers[lesion] && (
            <p className="warning-text">
              Active layer is hidden.
            </p>
          )}

          <hr />

          <h2>Dataset Export</h2>

          <button disabled={!image || busy || !dimensions} onClick={() => void handleSave()}>
            Save Project
          </button>

          <button disabled={!image || busy || !dimensions} onClick={() => void handleSave(true)}>
            Export All TIFF Masks
          </button>

          <small>
            Save Project prepares a ZIP in the header. Download it or use Share / Save to Files. Export All TIFF Masks prepares a separate dataset ZIP. Save again after editing.
          </small>

          <hr />

          <h2>Keyboard Shortcuts</h2>

          <div className="shortcut-list">

            <div>
              <kbd>B</kbd>
              <span>Brush</span>
            </div>

            <div>
              <kbd>E</kbd>
              <span>Eraser</span>
            </div>

            <div>
              <kbd>P</kbd>
              <span>Pan</span>
            </div>

            <div>
              <kbd>Space</kbd>
              <span>Temporary pan</span>
            </div>

            <div>
              <kbd>[ / ]</kbd>
              <span>Brush size</span>
            </div>

            <div>
              <kbd>1–4</kbd>
              <span>Select lesion</span>
            </div>

            <div>
              <kbd>H</kbd>
              <span>Toggle layer</span>
            </div>

            <div>
              <kbd>Ctrl + Z</kbd>
              <span>Undo</span>
            </div>

            <div>
              <kbd>Ctrl + Shift + Z</kbd>
              <span>Redo</span>
            </div>

            <div>
              <kbd>R</kbd>
              <span>Reset view</span>
            </div>

            <div>
              <kbd>Scroll</kbd>
              <span>Zoom</span>
            </div>

          </div>
        </aside>

      </main>

      {/* STATUS BAR */}

      <footer className="status-bar">
        <span>
          {image?.name || "No image loaded"}
        </span>

        <span>
          {dimensions
            ? `${dimensions} px`
            : "Resolution: —"}
        </span>

        <span>Zoom: {Math.round(zoom)}%</span>

        <span>Active Layer: {lesion}</span>
      </footer>

    </div>
  );
}

// ============================================================
// AUTHENTICATION CONTROLLER
// ============================================================

function App() {
  const [authenticated, setAuthenticated] =
    useState(false);

  const [checkingSession, setCheckingSession] =
    useState(true);

  useEffect(() => {
    fetch("/api/auth/status", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error(
            "Authentication check failed"
          );
        }

        return response.json();
      })
      .then((data) => {
        setAuthenticated(
          data.authenticated === true
        );
      })
      .catch(() => {
        setAuthenticated(false);
      })
      .finally(() => {
        setCheckingSession(false);
      });
  }, []);

  // Loading screen while checking session.

  if (checkingSession) {
    return (
      <main className="login-page">
        <p className="auth-loading">
          Loading PRISM Annotator...
        </p>
      </main>
    );
  }

  // Display login page if not authenticated.

  if (!authenticated) {
    return (
      <Login
        onLogin={() => setAuthenticated(true)}
      />
    );
  }

  // Display annotation workspace if authenticated.

  return (
    <Annotator
      onLogout={() => setAuthenticated(false)}
    />
  );
}

export default App;