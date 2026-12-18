export interface PsaBone {
  name: string;
  parentIndex: number;
}

export interface PsaAnimInfo {
  name: string;
  totalBones: number;
  animRate: number;
  firstRawFrame: number;
  numRawFrames: number;
}

export interface PsaData {
  bones: PsaBone[];
  anims: PsaAnimInfo[];
  keys: {
    pos: Float32Array; // [totalKeys * 3]
    quat: Float32Array; // [totalKeys * 4]
  };
}

function readFixedAscii(buf: Buffer, offset: number, maxLen: number): string {
  const slice = buf.subarray(offset, offset + maxLen);
  const nullIdx = slice.indexOf(0);
  return slice
    .subarray(0, nullIdx >= 0 ? nullIdx : maxLen)
    .toString("utf8")
    .trim();
}

/**
 * Parses an ActorX .psa binary animation buffer.
 */
export function parsePsa(buf: Buffer): PsaData {
  let offset = 0;
  const bones: PsaBone[] = [];
  const anims: PsaAnimInfo[] = [];
  let pos = new Float32Array(0);
  let quat = new Float32Array(0);

  while (offset + 32 <= buf.length) {
    const chunkId = readFixedAscii(buf, offset, 20);
    const dataSize = buf.readUInt32LE(offset + 24);
    const dataCount = buf.readUInt32LE(offset + 28);
    offset += 32;

    const chunkBytes = dataSize * dataCount;
    if (offset + chunkBytes > buf.length) break;

    if (chunkId === "BONENAMES") {
      for (let i = 0; i < dataCount; i++) {
        const rec = offset + i * dataSize;
        const name = readFixedAscii(buf, rec, 64);
        const parentIndex = buf.readInt32LE(rec + 72);
        bones.push({ name, parentIndex });
      }
    } else if (chunkId === "ANIMINFO") {
      for (let i = 0; i < dataCount; i++) {
        const rec = offset + i * dataSize;
        const name = readFixedAscii(buf, rec, 64);
        const totalBones = buf.readInt32LE(rec + 128);
        const animRate = buf.readFloatLE(rec + 152);
        const firstRawFrame = buf.readInt32LE(rec + 160);
        const numRawFrames = buf.readInt32LE(rec + 164);
        anims.push({ name, totalBones, animRate, firstRawFrame, numRawFrames });
      }
    } else if (chunkId === "ANIMKEYS") {
      pos = new Float32Array(dataCount * 3);
      quat = new Float32Array(dataCount * 4);
      for (let i = 0; i < dataCount; i++) {
        const rec = offset + i * dataSize;
        pos[i * 3 + 0] = buf.readFloatLE(rec + 0);
        pos[i * 3 + 1] = buf.readFloatLE(rec + 4);
        pos[i * 3 + 2] = buf.readFloatLE(rec + 8);
        quat[i * 4 + 0] = buf.readFloatLE(rec + 12);
        quat[i * 4 + 1] = buf.readFloatLE(rec + 16);
        quat[i * 4 + 2] = buf.readFloatLE(rec + 20);
        quat[i * 4 + 3] = buf.readFloatLE(rec + 24);
      }
    }

    offset += chunkBytes;
  }

  return { bones, anims, keys: { pos, quat } };
}

export interface PsaRestPoseNode {
  parentName?: string;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
}

/**
 * Converts an ActorX .psa buffer into a minimal glTF 2.0 binary (.glb)
 * containing only the node hierarchy and animation tracks for retargeting.
 *
 * Uses UModel's UE->glTF bone-local convention (verified against Verna.gltf):
 *   pos = (px * 0.01, pz * 0.01, -py * 0.01)
 *   quat (child bones, b > 0) = (-qx, -qz, qy, qw)
 *   quat (root bone, b == 0)  = (qx, qz, -qy, qw)
 */
export function convertPsaToGlb(
  psaBuffer: Buffer,
  animIndex = 0,
  restPoseByName?: ReadonlyMap<string, PsaRestPoseNode>
): Buffer {
  const psa = parsePsa(psaBuffer);
  if (psa.bones.length === 0 || psa.anims.length === 0) {
    throw new Error("PSA file contains no bones or animation sequences");
  }

  const anim = psa.anims[Math.min(animIndex, psa.anims.length - 1)];
  const numBones = anim.totalBones || psa.bones.length;
  const numFrames = Math.max(1, anim.numRawFrames);
  const rate = anim.animRate > 0 ? anim.animRate : 30;

  // Build glTF nodes matching PSA bone names and parent-child hierarchy
  const nodes: Array<{
    name: string;
    children?: number[];
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
  }> = psa.bones.map((b) => ({ name: b.name }));

  const nodeIdxByName = new Map<string, number>();
  psa.bones.forEach((b, idx) => {
    if (b.name && !nodeIdxByName.has(b.name)) {
      nodeIdxByName.set(b.name, idx);
    }
  });

  const hasFlatHierarchy =
    psa.bones.length > 2 &&
    psa.bones.slice(1).every((b) => b.parentIndex <= 0);

  const sceneRoots: number[] = [];
  for (let i = 0; i < psa.bones.length; i++) {
    let p = psa.bones[i].parentIndex;
    if (hasFlatHierarchy && restPoseByName) {
      const parentName = restPoseByName.get(psa.bones[i].name)?.parentName;
      const mapped = parentName ? nodeIdxByName.get(parentName) : undefined;
      if (mapped !== undefined && mapped !== i) {
        p = mapped;
      }
    }
    if (i === 0 || p < 0 || p >= psa.bones.length || p === i) {
      sceneRoots.push(i);
    } else {
      const parentNode = nodes[p];
      if (!parentNode.children) parentNode.children = [];
      parentNode.children.push(i);
    }
  }

  // Time accessor + per-bone translation & rotation buffers
  const times = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    times[f] = f / rate;
  }

  const chunks: Buffer[] = [Buffer.from(times.buffer, times.byteOffset, times.byteLength)];
  let byteOffset = chunks[0].length;

  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number }> = [
    { buffer: 0, byteOffset: 0, byteLength: chunks[0].length },
  ];
  const accessors: Array<{
    bufferView: number;
    componentType: number;
    count: number;
    type: string;
    min?: number[];
    max?: number[];
  }> = [
    {
      bufferView: 0,
      componentType: 5126, // FLOAT
      count: numFrames,
      type: "SCALAR",
      min: [0],
      max: [times[numFrames - 1]],
    },
  ];

  const samplers: Array<{ input: number; output: number; interpolation: string }> = [];
  const channels: Array<{ sampler: number; target: { node: number; path: string } }> = [];

  for (let b = 0; b < numBones && b < psa.bones.length; b++) {
    const tArr = new Float32Array(numFrames * 3);
    const rArr = new Float32Array(numFrames * 4);

    for (let f = 0; f < numFrames; f++) {
      const keyIdx = (anim.firstRawFrame + f) * numBones + b;
      const px = psa.keys.pos[keyIdx * 3 + 0] ?? 0;
      const py = psa.keys.pos[keyIdx * 3 + 1] ?? 0;
      const pz = psa.keys.pos[keyIdx * 3 + 2] ?? 0;

      // UE centimeters (Z-up) -> glTF meters (Y-up): (X, Z, -Y)
      tArr[f * 3 + 0] = px * 0.01;
      tArr[f * 3 + 1] = pz * 0.01;
      tArr[f * 3 + 2] = -py * 0.01;

      const qx = psa.keys.quat[keyIdx * 4 + 0] ?? 0;
      const qy = psa.keys.quat[keyIdx * 4 + 1] ?? 0;
      const qz = psa.keys.quat[keyIdx * 4 + 2] ?? 0;
      const qw = psa.keys.quat[keyIdx * 4 + 3] ?? 1;

      if (b === 0) {
        rArr[f * 4 + 0] = qx;
        rArr[f * 4 + 1] = qz;
        rArr[f * 4 + 2] = -qy;
        rArr[f * 4 + 3] = qw;
      } else {
        rArr[f * 4 + 0] = -qx;
        rArr[f * 4 + 1] = -qz;
        rArr[f * 4 + 2] = qy;
        rArr[f * 4 + 3] = qw;
      }
    }

    // Set rest translation/rotation on node from restPoseByName (if provided) or frame 0
    const restNode = restPoseByName?.get(psa.bones[b].name);
    nodes[b].translation = restNode?.translation
      ? [...restNode.translation]
      : [tArr[0], tArr[1], tArr[2]];
    nodes[b].rotation = restNode?.rotation
      ? [...restNode.rotation]
      : [rArr[0], rArr[1], rArr[2], rArr[3]];

    const tBuf = Buffer.from(tArr.buffer, tArr.byteOffset, tArr.byteLength);
    const tViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: tBuf.length });
    byteOffset += tBuf.length;
    chunks.push(tBuf);

    const tAccIdx = accessors.length;
    accessors.push({
      bufferView: tViewIdx,
      componentType: 5126,
      count: numFrames,
      type: "VEC3",
    });

    const tSamplerIdx = samplers.length;
    samplers.push({ input: 0, output: tAccIdx, interpolation: "LINEAR" });
    channels.push({ sampler: tSamplerIdx, target: { node: b, path: "translation" } });

    const rBuf = Buffer.from(rArr.buffer, rArr.byteOffset, rArr.byteLength);
    const rViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: rBuf.length });
    byteOffset += rBuf.length;
    chunks.push(rBuf);

    const rAccIdx = accessors.length;
    accessors.push({
      bufferView: rViewIdx,
      componentType: 5126,
      count: numFrames,
      type: "VEC4",
    });

    const rSamplerIdx = samplers.length;
    samplers.push({ input: 0, output: rAccIdx, interpolation: "LINEAR" });
    channels.push({ sampler: rSamplerIdx, target: { node: b, path: "rotation" } });
  }

  const binRaw = Buffer.concat(chunks);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunk =
    binPad > 0 ? Buffer.concat([binRaw, Buffer.alloc(binPad, 0)]) : binRaw;

  const gltfDoc = {
    asset: { version: "2.0", generator: "gacha-models-psaToGlb" },
    scene: 0,
    scenes: [{ nodes: sceneRoots }],
    nodes,
    buffers: [{ byteLength: binChunk.length }],
    bufferViews,
    accessors,
    animations: [{ name: anim.name || "idle", samplers, channels }],
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltfDoc), "utf8");
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk =
    jsonPad > 0 ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLen);
  out.write("glTF", 0, "ascii");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);

  out.writeUInt32LE(jsonChunk.length, 12);
  out.write("JSON", 16, "ascii");
  jsonChunk.copy(out, 20);

  const binHeaderOffset = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binHeaderOffset);
  out.write("BIN\0", binHeaderOffset + 4, "ascii");
  binChunk.copy(out, binHeaderOffset + 8);

  return out;
}
