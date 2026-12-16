// Baseline little-endian, uncompressed, 1-bit palette TIFF.
export function encodeTiff(width: number, height: number, packed: Uint8Array): ArrayBuffer {
  const stride = Math.ceil(width / 8), rows = 15;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || packed.length !== stride * height) throw new Error('Invalid mask dimensions');
  const strips = Math.ceil(height / rows), count = 12;
  const palette = 8 + 2 + count * 12 + 4;
  const offsets = palette + 12, sizes = offsets + strips * 4, pixels = sizes + strips * 4;
  const buffer = new ArrayBuffer(pixels + packed.length), v = new DataView(buffer);
  v.setUint16(0, 0x4949, true); v.setUint16(2, 42, true); v.setUint32(4, 8, true); v.setUint16(8, count, true);
  let p = 10;
  function tag(id: number, type: number, n: number, value: number) {
    v.setUint16(p,id,true); v.setUint16(p+2,type,true); v.setUint32(p+4,n,true); v.setUint32(p+8,value,true); p+=12;
  }
  tag(256,4,1,width); tag(257,4,1,height); tag(258,3,1,1); tag(259,3,1,1);
  tag(262,3,1,3); tag(266,3,1,1); tag(273,4,strips,strips===1?pixels:offsets);
  tag(274,3,1,1); tag(277,3,1,1); tag(278,4,1,rows);
  tag(279,4,strips,strips===1?packed.length:sizes); tag(320,3,6,palette);
  v.setUint16(palette+2,65535,true);
  for(let i=0;i<strips;i++) {
    v.setUint32(offsets+i*4,pixels+i*rows*stride,true);
    v.setUint32(sizes+i*4,Math.min(rows,height-i*rows)*stride,true);
  }
  new Uint8Array(buffer,pixels).set(packed);
  return buffer;
}

export async function maskToTiff(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const canvas = document.createElement('canvas');
  try {
    const img = new Image(); img.src = url; await img.decode();
    const width = img.naturalWidth, height = img.naturalHeight;
    const stride = Math.ceil(width/8), packed = new Uint8Array(stride*height);
    // Read small bands to avoid allocating a full extra RGBA canvas on iPad.
    canvas.width = width; canvas.height = Math.min(64,height);
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    if (!ctx) throw new Error('Unable to create mask canvas');
    let foreground = 0;
    for(let y=0;y<height;y+=64) {
      const h=Math.min(64,height-y);
      ctx.clearRect(0,0,width,canvas.height);
      ctx.drawImage(img,0,y,width,h,0,0,width,h);
      const rgba=ctx.getImageData(0,0,width,h).data;
      for(let r=0;r<h;r++) for(let x=0;x<width;x++) {
        if(rgba[(r*width+x)*4+3]>=128) {packed[(y+r)*stride+(x>>3)] |= 128>>(x&7); foreground++;}
      }
    }
    return {buffer:encodeTiff(width,height,packed),width,height,foreground};
  } finally {canvas.width=0; canvas.height=0; URL.revokeObjectURL(url);}
}
