'use strict';

// Reusable indexed pixel-art tiles. Colour 0 is transparent.
const {crc32, deflateSync} = require('node:zlib');

function chunk(type, data) {
  const head = Buffer.alloc(8), footer = Buffer.alloc(4);
  head.writeUInt32BE(data.length); head.write(type, 4);
  footer.writeUInt32BE(crc32(data, crc32(head.subarray(4))));
  return Buffer.concat([head,data,footer]);
}
function squareTile(width, palette, pixels) {
  if (width*width!==pixels.length || palette.length>256) throw new RangeError('Invalid indexed tile');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(width,4);
  header[8] = 8; header[9] = 3;
  const scanlines = Buffer.alloc(width * (width+1));
  for (let y=0;y<width;y++) pixels.copy(scanlines, y*(width+1)+1, y*width, (y+1)*width);
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',header), chunk('PLTE',Buffer.from(palette.join(''),'hex')),
    chunk('tRNS',Buffer.from([0])), chunk('IDAT',deflateSync(scanlines,{level:9})),chunk('IEND',Buffer.alloc(0))
  ]);
}

module.exports = {squareTile};
