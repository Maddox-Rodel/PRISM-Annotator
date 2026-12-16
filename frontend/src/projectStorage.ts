import { maskToTiff } from "./tiffEncoder";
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

export async function exportDataset(image: File, masks: Record<string, Blob>) {
  const zip = new JSZip();
  const folders = ['1. Microaneurysms','2. Haemorrhages','3. Hard Exudates','4. Soft Exudates'];
  const stem = image.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_.-]/g,'_') || 'retina';
  const originalName = stem + (image.type === 'image/png' ? '.png' : '.jpg');
  zip.file(`Original Images/${originalName}`,image);
  const source = await decode(image);
  const counts: Record<string, number> = {};
  for (const [i,id] of layers.entries()) {
    const result = await maskToTiff(masks[id]);
    if (result.width !== source.naturalWidth || result.height !== source.naturalHeight) throw new Error(`Invalid ${id} dimensions`);
    zip.file(`Groundtruths/${folders[i]}/${stem}_${id}.tif`,result.buffer);
    counts[id] = result.foreground;
  }
  zip.file('metadata.json',JSON.stringify({format:'PRISM IDRiD-style dataset',version:1,originalName,sourceFilename:image.name,width:source.naturalWidth,height:source.naturalHeight,alphaThreshold:128,foregroundPixels:counts,reviewStatus:'unverified',exportedAt:new Date().toISOString()},null,2));
  return {blob:await zip.generateAsync({type:'blob',compression:'DEFLATE'}),name:`${stem}_Dataset.zip`};
}
