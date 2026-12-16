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

export type DatasetImage = { id: string; image: File; masks: Record<string, Blob> | null };
export async function decodeMasks(masks: DatasetImage["masks"]) {
  if (!masks) return null;
  const result: Record<string, HTMLImageElement> = {};
  for (const id of layers) result[id] = await decode(masks[id]);
  return result;
}
export async function validateImage(image: File) {
  if (!["image/jpeg", "image/png"].includes(image.type)) throw new Error("Use JPEG or PNG images.");
  const source = await decode(image);
  if (!source.naturalWidth || !source.naturalHeight) throw new Error("Invalid image.");
}
async function masksFor(item: DatasetImage) {
  if (item.masks) return item.masks;
  const source = await decode(item.image);
  const canvas = document.createElement("canvas");
  canvas.width = source.naturalWidth; canvas.height = source.naturalHeight;
  try {
    const blank = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("Blank mask encoding failed")), "image/png"));
    return Object.fromEntries(layers.map(id => [id, blank]));
  } finally { canvas.width = 0; canvas.height = 0; }
}
export async function saveCollection(items: DatasetImage[]) {
  const zip = new JSZip();
  const images = [];
  for (const [i,item] of items.entries()) {
    const path = `images/${i}/original.${item.image.type === "image/png" ? "png" : "jpg"}`;
    zip.file(path, item.image);
    if (item.masks) for (const id of layers) zip.file(`images/${i}/masks/${id}.png`, item.masks[id]);
    images.push({ filename: item.image.name, image: path, hasMasks: !!item.masks });
  }
  zip.file("metadata.json", JSON.stringify({version:2, images, savedAt:new Date().toISOString()},null,2));
  return {blob:await zip.generateAsync({type:"blob"}),name:"PRISM_Project.zip"};
}
export async function openCollection(file: File): Promise<DatasetImage[]> {
  if (file.size > 500 * 1024 * 1024) throw new Error("Project exceeds 500 MB.");
  const zip = await JSZip.loadAsync(file);
  const entry = zip.file("metadata.json");
  if (!entry) throw new Error("Missing project metadata.");
  const meta = JSON.parse(await entry.async("string"));
  if (meta.version === 1) {
    const old = await openProject(file);
    const masks: Record<string, Blob> = {};
    for (const id of layers) masks[id] = new Blob([await zip.file(`masks/${id}.png`)!.async("arraybuffer")],{type:"image/png"});
    return [{id:crypto.randomUUID(),image:old.image,masks}];
  }
  if (meta.version !== 2 || !Array.isArray(meta.images) || !meta.images.length || meta.images.length > 200) throw new Error("Unsupported project format.");
  const items: DatasetImage[] = [];
  for (const [i,m] of meta.images.entries()) {
    if (typeof m.filename !== "string" || ![`images/${i}/original.jpg`,`images/${i}/original.png`].includes(m.image) || typeof m.hasMasks !== "boolean") throw new Error("Invalid image metadata.");
    const original = zip.file(m.image);
    if (!original) throw new Error("Missing original image.");
    const image = new File([await original.async("blob")],m.filename,{type:m.image.endsWith("png")?"image/png":"image/jpeg"});
    const source = await decode(image);
    const masks: Record<string, Blob> | null = m.hasMasks ? {} : null;
    if (masks) for (const id of layers) {
      const entry = zip.file(`images/${i}/masks/${id}.png`);
      if (!entry) throw new Error(`Missing ${id} mask.`);
      const blob = new Blob([await entry.async("arraybuffer")],{type:"image/png"});
      const mask = await decode(blob);
      if (mask.naturalWidth !== source.naturalWidth || mask.naturalHeight !== source.naturalHeight) throw new Error("Invalid mask dimensions.");
      masks[id] = blob;
    }
    items.push({id:crypto.randomUUID(),image,masks});
  }
  return items;
}
export async function exportCollection(items: DatasetImage[]) {
  const zip = new JSZip();
  const folders = ['1. Microaneurysms','2. Haemorrhages','3. Hard Exudates','4. Soft Exudates'];
  const used = new Set<string>();
  const images = [];
  for (const item of items) {
    const base = item.image.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_.-]/g,'_') || 'retina';
    let stem = base, n = 2;
    while (used.has(stem.toLowerCase())) stem = `${base}_${n++}`;
    used.add(stem.toLowerCase());
    const originalName = stem + (item.image.type === 'image/png' ? '.png' : '.jpg');
    zip.file(`Original Images/${originalName}`,item.image);
    const source = await decode(item.image);
    const masks = await masksFor(item);
    const counts: Record<string, number> = {};
    for (const [i,id] of layers.entries()) {
      const result = await maskToTiff(masks[id]);
      if (result.width !== source.naturalWidth || result.height !== source.naturalHeight) throw new Error(`Invalid ${id} dimensions`);
      zip.file(`Groundtruths/${folders[i]}/${stem}_${id}.tif`,result.buffer);
      counts[id] = result.foreground;
    }
    images.push({originalName,sourceFilename:item.image.name,width:source.naturalWidth,height:source.naturalHeight,foregroundPixels:counts,reviewStatus:'unverified'});
  }
  zip.file('metadata.json',JSON.stringify({format:'PRISM IDRiD-style dataset',version:2,alphaThreshold:128,images,exportedAt:new Date().toISOString()},null,2));
  return {blob:await zip.generateAsync({type:'blob',compression:'DEFLATE'}),name:'PRISM_Dataset.zip'};
}
