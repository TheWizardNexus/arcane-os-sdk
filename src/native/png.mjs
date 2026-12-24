import {crc32, deflateSync, inflate} from 'node:zlib';
import {promisify} from 'node:util';

const inflateImage = promisify(inflate);

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(left, above, upperLeft) {
    const prediction = left + above - upperLeft;
    const a = Math.abs(prediction - left);
    const b = Math.abs(prediction - above);
    const c = Math.abs(prediction - upperLeft);
    return a <= b && a <= c ? left : b <= c ? above : upperLeft;
}

function pngChunk(type, data) {
    const name = Buffer.from(type, 'ascii');
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length, 0);
    name.copy(chunk, 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return chunk;
}

/** Decode a PNG buffer into 8-bit RGBA pixels. */
export async function readPng(source) {
    if (!source.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('The selected PNG has no PNG signature.');
    }
    let header;
    let palette;
    let transparency;
    const compressed = [];
    let ended = false;
    for (let offset = 8; offset < source.length;) {
        const length = source.readUInt32BE(offset);
        const type = source.toString('ascii', offset + 4, offset + 8);
        const end = offset + 12 + length;
        if (end > source.length) {
            throw new Error(`The selected PNG has an incomplete ${type} chunk.`);
        }
        const data = source.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') header = data;
        else if (type === 'PLTE') palette = data;
        else if (type === 'tRNS') transparency = data;
        else if (type === 'IDAT') compressed.push(data);
        else if (type === 'IEND') {
            ended = true;
            break;
        }
        offset = end;
    }
    if (!header || !ended) {
        throw new Error('The selected PNG is missing its image header or end marker.');
    }
    const width = header.readUInt32BE(0);
    const height = header.readUInt32BE(4);
    const depth = header[8];
    const type = header[9];
    const channelCounts = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4};
    const channels = channelCounts[type];
    const depths = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16]
    };
    if (!width || !height || !channels || !depths[type].includes(depth)
        || header[10] !== 0 || header[11] !== 0 || ![0, 1].includes(header[12])) {
        throw new Error('The selected PNG image header uses an unsupported PNG encoding.');
    }
    if (type === 3 && !palette) {
        throw new Error('The selected indexed PNG has no palette.');
    }
    const scanlines = await inflateImage(Buffer.concat(compressed));
    const pixels = Buffer.alloc(width * height * 4);
    const passes = header[12] === 0 ? [
        [0, 0, 1, 1]
    ] : [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2]
    ];
    let position = 0;
    for (const [startX, startY, stepX, stepY] of passes) {
        const columns = Math.max(0, Math.ceil((width - startX) / stepX));
        const rows = Math.max(0, Math.ceil((height - startY) / stepY));
        if (!columns || !rows) continue;
        const stride = Math.ceil(columns * channels * depth / 8);
        const filterStride = Math.max(1, Math.ceil(channels * depth / 8));
        let previous = Buffer.alloc(stride);
        for (let row = 0; row < rows; row++) {
            const filter = scanlines[position++];
            if (filter > 4 || position + stride > scanlines.length) {
                throw new Error('The selected PNG has an incomplete or invalid scanline.');
            }
            const current = Buffer.from(scanlines.subarray(position, position + stride));
            position += stride;
            for (let column = 0; column < stride; column++) {
                const left = column >= filterStride ? current[column - filterStride] : 0;
                const above = previous[column];
                const upperLeft = column >= filterStride ? previous[column - filterStride] : 0;
                let predictor = 0;
                if (filter === 1) predictor = left;
                else if (filter === 2) predictor = above;
                else if (filter === 3) predictor = Math.floor((left + above) / 2);
                else if (filter === 4) predictor = paeth(left, above, upperLeft);
                current[column] = (current[column] + predictor) & 255;
            }
            function sample(index) {
                if (depth === 16) return current.readUInt16BE(index * 2);
                if (depth === 8) return current[index];
                const bit = index * depth;
                return (current[Math.floor(bit / 8)] >> (8 - depth - bit % 8)) & ((1 << depth) - 1);
            }
            function channel(value) {
                return Math.round(value * 255 / (2 ** depth - 1));
            }
            for (let column = 0; column < columns; column++) {
                const sampleOffset = column * channels;
                const first = sample(sampleOffset);
                const output = ((startY + row * stepY) * width + startX + column * stepX) * 4;
                let red;
                let green;
                let blue;
                let alpha = 255;
                if (type === 3) {
                    if (first * 3 + 2 >= palette.length) {
                        throw new Error('The selected PNG references a missing palette entry.');
                    }
                    red = palette[first * 3];
                    green = palette[first * 3 + 1];
                    blue = palette[first * 3 + 2];
                    alpha = transparency?.[first] ?? 255;
                } else if (type === 0 || type === 4) {
                    red = channel(first);
                    green = red;
                    blue = red;
                    if (type === 4) {
                        alpha = channel(sample(sampleOffset + 1));
                    } else if (transparency && first === transparency.readUInt16BE(0)) {
                        alpha = 0;
                    }
                } else {
                    const second = sample(sampleOffset + 1);
                    const third = sample(sampleOffset + 2);
                    red = channel(first);
                    green = channel(second);
                    blue = channel(third);
                    if (type === 6) {
                        alpha = channel(sample(sampleOffset + 3));
                    } else if (transparency && first === transparency.readUInt16BE(0)
                        && second === transparency.readUInt16BE(2) && third === transparency.readUInt16BE(4)) {
                        alpha = 0;
                    }
                }
                pixels[output] = red;
                pixels[output + 1] = green;
                pixels[output + 2] = blue;
                pixels[output + 3] = alpha;
            }
            previous = current;
        }
    }
    return {width, height, pixels};
}

/** Bilinearly scale and center an RGBA raster inside target dimensions. */
export function scaleRgba({width, height, pixels}, targetWidth, targetHeight) {
    const output = Buffer.alloc(targetWidth * targetHeight * 4);
    const scale = Math.min(targetWidth / width, targetHeight / height);
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    const left = (targetWidth - drawWidth) / 2;
    const top = (targetHeight - drawHeight) / 2;
    for (let y = 0; y < targetHeight; y++) {
        for (let x = 0; x < targetWidth; x++) {
            if (x + 0.5 < left || x + 0.5 >= left + drawWidth || y + 0.5 < top || y + 0.5 >= top + drawHeight) {
                continue;
            }
            const sourceX = Math.max(0, Math.min(width - 1, (x + 0.5 - left) / scale - 0.5));
            const sourceY = Math.max(0, Math.min(height - 1, (y + 0.5 - top) / scale - 0.5));
            const x0 = Math.floor(sourceX);
            const y0 = Math.floor(sourceY);
            const x1 = Math.min(width - 1, x0 + 1);
            const y1 = Math.min(height - 1, y0 + 1);
            const dx = sourceX - x0;
            const dy = sourceY - y0;
            const samples = [
                [x0, y0, (1 - dx) * (1 - dy)],
                [x1, y0, dx * (1 - dy)],
                [x0, y1, (1 - dx) * dy],
                [x1, y1, dx * dy]
            ];
            const color = [0, 0, 0];
            let alpha = 0;
            for (const [sx, sy, weight] of samples) {
                const input = (sy * width + sx) * 4;
                const contribution = pixels[input + 3] * weight;
                alpha += contribution;
                for (let component = 0; component < 3; component++) {
                    color[component] += pixels[input + component] * contribution;
                }
            }
            if (alpha) {
                const destination = (y * targetWidth + x) * 4;
                output[destination] = Math.round(color[0] / alpha);
                output[destination + 1] = Math.round(color[1] / alpha);
                output[destination + 2] = Math.round(color[2] / alpha);
                output[destination + 3] = Math.round(alpha);
            }
        }
    }
    return output;
}

/** Encode an 8-bit RGBA pixel buffer into a valid PNG buffer. */
export function encodePng(width, height, pixels) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const stride = width * 4;
    const rows = Buffer.alloc(height * (1 + stride));
    for (let y = 0; y < height; y++) {
        const rowOffset = y * (1 + stride);
        rows[rowOffset] = 0;
        pixels.copy(rows, rowOffset + 1, y * stride, (y + 1) * stride);
    }
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', header),
        pngChunk('IDAT', deflateSync(rows)),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

/** Parse an ICO container into raw icon entries. */
export function readIco(source) {
    if (source.readUInt16LE(0) !== 0 || source.readUInt16LE(2) !== 1) {
        throw new Error('The selected ICO has no icon directory.');
    }
    const images = [];
    const count = source.readUInt16LE(4);
    if (!count) throw new Error('The selected ICO contains no images.');
    for (let index = 0; index < count; index++) {
        const entry = 6 + index * 16;
        const length = source.readUInt32LE(entry + 8);
        const offset = source.readUInt32LE(entry + 12);
        if (!length || offset + length > source.length) {
            throw new Error('The selected ICO contains an incomplete image.');
        }
        images.push({
            width: source[entry] || 256,
            height: source[entry + 1] || 256,
            colors: source[entry + 2],
            planes: source.readUInt16LE(entry + 4),
            depth: source.readUInt16LE(entry + 6),
            data: source.subarray(offset, offset + length)
        });
    }
    return images;
}

/** Decode the highest-resolution entry of an ICO file to an RGBA raster. */
export async function decodeLargestIcoImage(source) {
    const entries = readIco(source);
    entries.sort((left, right) => (right.width * right.height) - (left.width * left.height));
    for (const entry of entries) {
        if (entry.data.subarray(0, 8).equals(PNG_SIGNATURE)) {
            return readPng(entry.data);
        }
        if (entry.data.length >= 40) {
            const headerSize = entry.data.readUInt32LE(0);
            const width = entry.data.readInt32LE(4);
            const totalHeight = entry.data.readInt32LE(8);
            const bpp = entry.data.readUInt16LE(14);
            const height = Math.abs(totalHeight / 2);
            if (headerSize >= 40 && width > 0 && height > 0 && bpp === 32) {
                const pixelOffset = headerSize;
                const pixelBytes = width * height * 4;
                if (pixelOffset + pixelBytes <= entry.data.length) {
                    const pixels = Buffer.alloc(pixelBytes);
                    for (let y = 0; y < height; y++) {
                        const sourceRow = totalHeight > 0 ? height - 1 - y : y;
                        for (let x = 0; x < width; x++) {
                            const src = pixelOffset + (sourceRow * width + x) * 4;
                            const dst = (y * width + x) * 4;
                            pixels[dst] = entry.data[src + 2];
                            pixels[dst + 1] = entry.data[src + 1];
                            pixels[dst + 2] = entry.data[src];
                            pixels[dst + 3] = entry.data[src + 3];
                        }
                    }
                    return {width, height, pixels};
                }
            }
        }
    }
    throw new Error('The selected ICO does not contain a supported PNG or 32-bit RGBA bitmap.');
}
