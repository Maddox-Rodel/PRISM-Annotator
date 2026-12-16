import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { flushSync } from "react-dom";

export const LESIONS = [
  { id: "MA", name: "Microaneurysms", color: "#22d3ee" },
  { id: "HE", name: "Hemorrhages", color: "#ef4444" },
  { id: "EX", name: "Hard Exudates", color: "#facc15" },
  { id: "SE", name: "Soft Exudates", color: "#4ade80" },
] as const;

type Point = {
  x: number;
  y: number;
};

type HistoryEntry = {
  layer: string;
  x: number;
  y: number;
  before: ImageData;
  after: ImageData;
};

type Stroke = {
  layer: string;
  tool: string;
  brushSize: number;
  previous: Point;
  before: ImageData;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type CanvasApi = { snapshot: () => Promise<Record<string, Blob>> };

type Props = {
  imageUrl: string;
  locked: boolean;
  onEdit: () => void;
  initialMasks: Record<string, HTMLImageElement> | null;
  canvasApi: React.RefObject<CanvasApi | null>;
  lesion: string;
  tool: string;
  brushSize: number;
  opacity: number;
  zoom: number;
  brightness: number;
  contrast: number;
  visibleLayers: Record<string, boolean>;
  onDimensions: (dimensions: string) => void;
  onZoomChange: (zoom: number) => void;
};

const MAX_HISTORY = 50;
const MAX_HISTORY_BYTES = 128 * 1024 * 1024;

export default function AnnotationCanvas({
  imageUrl,
  locked,
  onEdit,
  initialMasks,
  canvasApi,
  lesion,
  tool,
  brushSize,
  opacity,
  zoom,
  brightness,
  contrast,
  visibleLayers,
  onDimensions,
  onZoomChange,
}: Props) {
  const imageRef = useRef<HTMLImageElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const canvasRefs = useRef<
    Record<string, HTMLCanvasElement | null>
  >({});

  const strokeRef = useRef<Stroke | null>(null);
  const panStart = useRef<Point | null>(null);
  const pointerId = useRef<number | null>(null);

  const touches = useRef(new Map<number, Point>());
  const undoStack = useRef<HistoryEntry[]>([]);
  const redoStack = useRef<HistoryEntry[]>([]);

  const [historyCounts, setHistoryCounts] = useState({
    undo: 0,
    redo: 0,
  });

  const [size, setSize] = useState({
    width: 0,
    height: 0,
  });

  const [cursor, setCursor] = useState<{
    x: number;
    y: number;
    diameter: number;
  } | null>(null);

  const [spacePressed, setSpacePressed] =
    useState(false);

  const activeTool = spacePressed ? "Pan" : tool;

  const activeColor =
    LESIONS.find((item) => item.id === lesion)?.color ||
    "#ffffff";

  function updateHistoryCounts() {
    setHistoryCounts({
      undo: undoStack.current.length,
      redo: redoStack.current.length,
    });
  }

  function initializeCanvases() {
    const image = imageRef.current;
    if (!image) return;

    const width = image.naturalWidth;
    const height = image.naturalHeight;

    setSize({ width, height });
    onDimensions(`${width} × ${height}`);

    LESIONS.forEach((item) => {
      const canvas = canvasRefs.current[item.id];

      if (canvas) {
        canvas.width = width;
        canvas.height = height;
        const mask = initialMasks?.[item.id];
        if (mask) canvas.getContext("2d")?.drawImage(mask, 0, 0);
      }
    });

    undoStack.current = [];
    redoStack.current = [];
    updateHistoryCounts();
  }

  useEffect(() => {
    canvasApi.current = {
      async snapshot() {
        if (!size.width || strokeRef.current) throw new Error("Finish drawing and wait for the image to load.");
        const result: Record<string, Blob> = {};
        // Start all encodes in the same turn to capture a consistent snapshot.
        await Promise.all(LESIONS.map(item => new Promise<void>((resolve, reject) => {
          const canvas = canvasRefs.current[item.id];
          if (!canvas) { reject(new Error("Missing layer")); return; }
          canvas.toBlob(blob => {
            if (!blob) { reject(new Error("Mask encoding failed")); return; }
            result[item.id] = blob;
            resolve();
          }, "image/png");
        })));
        return result;
      },
    };
    return () => { canvasApi.current = null; };
  }, [canvasApi, size.width]);

  function getContext(layer: string) {
    return canvasRefs.current[layer]?.getContext(
      "2d",
      { willReadFrequently: true }
    );
  }

  function getPoint(
    event: PointerEvent<HTMLDivElement>
  ): Point {
    const rect =
      surfaceRef.current!.getBoundingClientRect();

    return {
      x: Math.max(
        0,
        Math.min(
          size.width - 1,
          ((event.clientX - rect.left) / rect.width) *
            size.width
        )
      ),
      y: Math.max(
        0,
        Math.min(
          size.height - 1,
          ((event.clientY - rect.top) / rect.height) *
            size.height
        )
      ),
    };
  }

  function updateCursor(
    event: PointerEvent<HTMLDivElement>
  ) {
    if (
      activeTool === "Pan" ||
      !size.width ||
      !visibleLayers[lesion]
    ) {
      setCursor(null);
      return;
    }

    const rect =
      surfaceRef.current!.getBoundingClientRect();

    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    if (
      x < 0 ||
      y < 0 ||
      x > rect.width ||
      y > rect.height
    ) {
      setCursor(null);
      return;
    }

    setCursor({
      x,
      y,
      diameter:
        brushSize * (rect.width / size.width),
    });
  }

  function expandStrokeBounds(
    stroke: Stroke,
    point: Point
  ) {
    const radius = stroke.brushSize / 2 + 2;

    stroke.minX = Math.min(
      stroke.minX,
      point.x - radius
    );

    stroke.minY = Math.min(
      stroke.minY,
      point.y - radius
    );

    stroke.maxX = Math.max(
      stroke.maxX,
      point.x + radius
    );

    stroke.maxY = Math.max(
      stroke.maxY,
      point.y + radius
    );
  }

  function paint(
    start: Point,
    end: Point,
    stroke: Stroke
  ) {
    const ctx = getContext(stroke.layer);
    if (!ctx) return;

    const color =
      LESIONS.find(
        (item) => item.id === stroke.layer
      )?.color || "#ffffff";

    ctx.save();

    ctx.globalCompositeOperation =
      stroke.tool === "Eraser"
        ? "destination-out"
        : "source-over";

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = stroke.brushSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(
      end.x,
      end.y,
      stroke.brushSize / 2,
      0,
      Math.PI * 2
    );
    ctx.fill();

    ctx.restore();

    expandStrokeBounds(stroke, start);
    expandStrokeBounds(stroke, end);
  }

  function cropImageData(
    source: ImageData,
    x: number,
    y: number,
    width: number,
    height: number
  ) {
    const result = new ImageData(width, height);

    for (let row = 0; row < height; row++) {
      const start =
        ((y + row) * source.width + x) * 4;

      const end = start + width * 4;

      result.data.set(
        source.data.subarray(start, end),
        row * width * 4
      );
    }

    return result;
  }

  function pushHistory(entry: HistoryEntry) {
    onEdit();
    undoStack.current.push(entry);
    redoStack.current = [];

    let totalBytes = undoStack.current.reduce(
      (sum, item) =>
        sum +
        item.before.data.byteLength +
        item.after.data.byteLength,
      0
    );

    while (
      undoStack.current.length > 1 &&
      (
        undoStack.current.length > MAX_HISTORY ||
        totalBytes > MAX_HISTORY_BYTES
      )
    ) {
      const removed = undoStack.current.shift();

      if (removed) {
        totalBytes -=
          removed.before.data.byteLength +
          removed.after.data.byteLength;
      }
    }

    updateHistoryCounts();
  }

  function finishStroke() {
    const stroke = strokeRef.current;
    if (!stroke) return;

    strokeRef.current = null;

    const ctx = getContext(stroke.layer);
    if (!ctx) return;

    const x = Math.max(
      0,
      Math.floor(stroke.minX)
    );

    const y = Math.max(
      0,
      Math.floor(stroke.minY)
    );

    const right = Math.min(
      size.width,
      Math.ceil(stroke.maxX)
    );

    const bottom = Math.min(
      size.height,
      Math.ceil(stroke.maxY)
    );

    const width = right - x;
    const height = bottom - y;

    if (width <= 0 || height <= 0) return;

    const before = cropImageData(
      stroke.before,
      x,
      y,
      width,
      height
    );

    const after = ctx.getImageData(
      x,
      y,
      width,
      height
    );

    pushHistory({
      layer: stroke.layer,
      x,
      y,
      before,
      after,
    });
  }

  function undo() {
    if (locked || strokeRef.current) return;

    const entry = undoStack.current.pop();
    if (!entry) return;

    const ctx = getContext(entry.layer);

    ctx?.putImageData(
      entry.before,
      entry.x,
      entry.y
    );

    onEdit();
    redoStack.current.push(entry);
    updateHistoryCounts();
  }

  function redo() {
    if (locked || strokeRef.current) return;

    const entry = redoStack.current.pop();
    if (!entry) return;

    const ctx = getContext(entry.layer);

    ctx?.putImageData(
      entry.after,
      entry.x,
      entry.y
    );

    onEdit();
    undoStack.current.push(entry);
    updateHistoryCounts();
  }

  function zoomAt(from: Point, to: Point, factor: number) {
    const surface = surfaceRef.current;
    const viewer = viewerRef.current;
    if (!surface || !viewer) return;
    const rect = surface.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (from.x - rect.left) / rect.width;
    const y = (from.y - rect.top) / rect.height;
    const next = Math.max(25, Math.min(800, zoom * factor));
    if (next !== zoom) {
      flushSync(() => onZoomChange(next));
    }
    const updated = surface.getBoundingClientRect();
    viewer.scrollLeft += updated.left + x * updated.width - to.x;
    viewer.scrollTop += updated.top + y * updated.height - to.y;
  }

  function touchGeometry() {
    const [a, b] = Array.from(touches.current.values());
    if (!a) return null;
    if (!b) return { center: a, distance: 0 };
    return {
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function handlePointerDown(
    event: PointerEvent<HTMLDivElement>
  ) {
    if (locked) return;
    if (event.pointerType === "touch") {
      event.preventDefault();
      if (pointerId.current !== null) return;
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      event.currentTarget.setPointerCapture(event.pointerId);
      setCursor(null);
      return;
    }
    if (touches.current.size) return;
    if (
      event.button !== 0 ||
      !size.width ||
      pointerId.current !== null
    ) {
      return;
    }

    event.preventDefault();

    if (activeTool === "Pan") {
      pointerId.current = event.pointerId;

      panStart.current = {
        x: event.clientX,
        y: event.clientY,
      };

      setCursor(null);

      event.currentTarget.setPointerCapture(
        event.pointerId
      );

      return;
    }

    if (!visibleLayers[lesion]) return;

    if (
      activeTool !== "Brush" &&
      activeTool !== "Eraser"
    ) {
      return;
    }

    const ctx = getContext(lesion);
    if (!ctx) return;

    const point = getPoint(event);

    const stroke: Stroke = {
      layer: lesion,
      tool: activeTool,
      brushSize,
      previous: point,

      before: ctx.getImageData(
        0,
        0,
        size.width,
        size.height
      ),

      minX: point.x,
      minY: point.y,
      maxX: point.x,
      maxY: point.y,
    };

    onEdit();
    strokeRef.current = stroke;
    pointerId.current = event.pointerId;

    event.currentTarget.setPointerCapture(
      event.pointerId
    );

    paint(point, point, stroke);
    updateCursor(event);
  }

  function handlePointerMove(
    event: PointerEvent<HTMLDivElement>
  ) {
    if (event.pointerType === "touch") {
      if (!touches.current.has(event.pointerId)) return;
      event.preventDefault();
      const before = touchGeometry();
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const after = touchGeometry();
      if (before && after) {
        const factor = before.distance > 1 && after.distance > 1
          ? after.distance / before.distance : 1;
        zoomAt(before.center, after.center, factor);
      }
      return;
    }
    if (touches.current.size) return;
    updateCursor(event);

    if (pointerId.current !== event.pointerId) {
      return;
    }

    if (panStart.current) {
      const viewer = viewerRef.current;

      if (viewer) {
        viewer.scrollLeft -=
          event.clientX - panStart.current.x;

        viewer.scrollTop -=
          event.clientY - panStart.current.y;
      }

      panStart.current = {
        x: event.clientX,
        y: event.clientY,
      };

      return;
    }

    const stroke = strokeRef.current;
    if (!stroke) return;

    const point = getPoint(event);

    paint(
      stroke.previous,
      point,
      stroke
    );

    stroke.previous = point;
  }

  function handlePointerUp(
    event: PointerEvent<HTMLDivElement>
  ) {
    if (event.pointerType === "touch") {
      touches.current.delete(event.pointerId);
      return;
    }
    if (pointerId.current !== event.pointerId) {
      return;
    }

    finishStroke();

    panStart.current = null;
    pointerId.current = null;

    if (
      event.currentTarget.hasPointerCapture(
        event.pointerId
      )
    ) {
      event.currentTarget.releasePointerCapture(
        event.pointerId
      );
    }
  }

  function clearLayer() {
    if (locked || strokeRef.current) return;

    const canvas = canvasRefs.current[lesion];
    const ctx = getContext(lesion);

    if (!canvas || !ctx) return;

    if (
      !window.confirm(
        `Clear all annotations for ${lesion}?`
      )
    ) {
      return;
    }

    const before = ctx.getImageData(
      0,
      0,
      canvas.width,
      canvas.height
    );

    ctx.clearRect(
      0,
      0,
      canvas.width,
      canvas.height
    );

    const after = ctx.getImageData(
      0,
      0,
      canvas.width,
      canvas.height
    );

    pushHistory({
      layer: lesion,
      x: 0,
      y: 0,
      before,
      after,
    });
  }

  // Mouse wheel zoom toward the cursor.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      if (strokeRef.current || panStart.current || touches.current.size) return;
      const point = { x: event.clientX, y: event.clientY };
      setCursor(null);
      zoomAt(point, point, event.deltaY < 0 ? 1.15 : 1 / 1.15);
    }
    viewer.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewer.removeEventListener("wheel", handleWheel);
  });

  // Undo, redo and temporary spacebar pan.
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

      if (event.code === "Space") {
        event.preventDefault();
        setSpacePressed(true);
        setCursor(null);
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "z"
      ) {
        event.preventDefault();

        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "y"
      ) {
        event.preventDefault();
        redo();
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (event.code === "Space") {
        setSpacePressed(false);
      }
    }

    function handleBlur() {
      setSpacePressed(false);
      setCursor(null);
    }

    window.addEventListener(
      "keydown",
      handleKeyDown
    );

    window.addEventListener(
      "keyup",
      handleKeyUp
    );

    window.addEventListener(
      "blur",
      handleBlur
    );

    return () => {
      window.removeEventListener(
        "keydown",
        handleKeyDown
      );

      window.removeEventListener(
        "keyup",
        handleKeyUp
      );

      window.removeEventListener(
        "blur",
        handleBlur
      );
    };
  });

  return (
    <div className="annotation-workspace">
      <div className="canvas-toolbar">
        <span>
          Active tool: {activeTool}
        </span>

        <div className="canvas-toolbar-actions">
          <button
            onClick={undo}
            disabled={historyCounts.undo === 0}
            title="Ctrl + Z"
          >
            ↶ Undo ({historyCounts.undo})
          </button>

          <button
            onClick={redo}
            disabled={historyCounts.redo === 0}
            title="Ctrl + Shift + Z"
          >
            ↷ Redo ({historyCounts.redo})
          </button>

          <button onClick={clearLayer}>
            Clear {lesion} Layer
          </button>
        </div>
      </div>

      <div
        ref={viewerRef}
        className="annotation-viewport"
        style={{ touchAction: "none" }}
      >
        <div
          ref={surfaceRef}
          className="annotation-surface"
          style={{
            width: `${zoom}%`,
            touchAction: "none",
            flexShrink: 0,
            cursor:
              activeTool === "Pan"
                ? "grab"
                : visibleLayers[lesion]
                  ? "none"
                  : "not-allowed",
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          onPointerLeave={() => setCursor(null)}
        >
          <img
            ref={imageRef}
            src={imageUrl}
            alt="Retinal fundus"
            className="annotation-image"
            draggable={false}
            onLoad={initializeCanvases}
            style={{
              filter:
                `brightness(${brightness}%) ` +
                `contrast(${contrast}%)`,
            }}
          />

          {LESIONS.map((item) => (
            <canvas
              key={item.id}
              ref={(element) => {
                canvasRefs.current[item.id] =
                  element;
              }}
              className="mask-layer"
              style={{
                opacity: opacity / 100,
                visibility: visibleLayers[item.id]
                  ? "visible"
                  : "hidden",
              }}
            />
          ))}

          {cursor &&
            activeTool !== "Pan" &&
            visibleLayers[lesion] && (
              <div
                className="brush-cursor"
                style={{
                  left: cursor.x,
                  top: cursor.y,
                  width: cursor.diameter,
                  height: cursor.diameter,
                  borderColor:
                    activeTool === "Eraser"
                      ? "#ffffff"
                      : activeColor,
                }}
              />
            )}
        </div>
      </div>
    </div>
  );
}
