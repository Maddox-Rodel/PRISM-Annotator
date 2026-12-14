import JSZip from "jszip";
const layers = ["MA", "HE", "EX", "SE"];
const limit = 100 * 1024 * 1024;

export async function saveProject(image: File, masks: Record<string, Blob>) {
  const zip = new JSZip();
  const extension = image.type === "image/png" ? "png" : "jpg";
  const path = `original.${extension}`;
  zip.file(path, image);
  for (const id of layers) zip.file(`masks/${id}.png`, masks[id]);
  zip.file("metadata.json", JSON.stringify({ version: 1, filename: image.name, image: path, savedAt: new Date().toISOString() }, null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${image.name.replace(/\.[^.]+$/, "")}_Project.zip` };
}

async function decode(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

export async function openProject(file: File) {
  if (file.size > limit) throw new Error("Project exceeds 100 MB.");
  const zip = await JSZip.loadAsync(file);
  const entry = zip.file("metadata.json");
  if (!entry) throw new Error("Missing project metadata.");
  const meta = JSON.parse(await entry.async("string"));
  if (meta.version !== 1 || typeof meta.filename !== "string" || !["original.jpg", "original.png"].includes(meta.image)) throw new Error("Unsupported project format.");
  const original = zip.file(meta.image);
  if (!original) throw new Error("Missing original image.");
  const image = new File([await original.async("blob")], meta.filename, { type: meta.image.endsWith("png") ? "image/png" : "image/jpeg" });
  const source = await decode(image);
  const masks: Record<string, HTMLImageElement> = {};
  for (const id of layers) {
    const entry = zip.file(`masks/${id}.png`);
    if (!entry) throw new Error(`Missing ${id} mask.`);
    const mask = await decode(new Blob([await entry.async("arraybuffer")], { type: "image/png" }));
    if (mask.naturalWidth !== source.naturalWidth || mask.naturalHeight !== source.naturalHeight) throw new Error(`Invalid ${id} mask dimensions.`);
    masks[id] = mask;
  }
  return { image, masks };
}
