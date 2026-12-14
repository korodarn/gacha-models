import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { MmdStandardMaterial } from "babylon-mmd/esm/Loader/mmdStandardMaterial";

import type { AuxTextureEntry, AuxTextureSlot, CharacterCatalogEntry } from "../types/catalog";

export type WuWaMaterialCategory = "hair" | "face" | "eye" | "skin" | "cloth";

export interface DiscoveredAuxMaps {
  category: WuWaMaterialCategory;
  isBangs: boolean;
  isEyeThroughHair: boolean;
  isMouthInterior: boolean;
  stem: string | null;
  normal: Texture | null;
  id: Texture | null;
  hairMask: Texture | null;
  lightDetail: Texture | null;
  skinLut: Texture | null;
  het: Texture | null;
}

function encodeRelativePath(relativePath: string): string {
  return relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function extractDiffuseStem(material: MmdStandardMaterial): string | null {
  const tex = material.diffuseTexture as Texture | null;
  if (!tex) return null;
  const raw = (tex.url || tex.name || "").replace(/^data:/i, "");
  if (!raw) return null;

  const clean = raw.split("?")[0].split("#")[0];
  const lastSlash = clean.lastIndexOf("/");
  const baseName = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  let decoded = baseName;
  try {
    decoded = decodeURIComponent(baseName);
  } catch {
    // Keep raw basename if malformed URI escape appears.
  }

  const dot = decoded.lastIndexOf(".");
  const withoutExt = dot > 0 ? decoded.slice(0, dot) : decoded;
  const stem = withoutExt.replace(/(?:_D\d*|_Diffuse)$/i, "");
  return stem.length > 0 ? stem : null;
}

export function classifyWuWaMaterial(
  materialName: string,
  stem: string | null
): WuWaMaterialCategory {
  const matLower = materialName.trim().toLowerCase();
  const combined = `${matLower} ${(stem ?? "").toLowerCase()}`;

  if (
    /(?:^|[^a-z])(eye|iris|pupil|lash|eyelash|brow|eyebrow|hitomi|mei|jie)(?:[^a-z]|$)|目|瞳|眉|まつ毛/.test(
      matLower
    ) ||
    /(?:^|[^a-z])(eye|iris|pupil|lash|brow|hitomi)(?:[^a-z]|$)|目|瞳|眉|まつ毛/.test(
      combined
    )
  ) {
    return "eye";
  }
  if (/(?:^|[^a-z])(face|head|kao)(?:[^a-z]|$)|顔/.test(combined)) {
    return "face";
  }
  if (/(?:^|[^a-z])(hair|bangs|ahoge|kami)(?:[^a-z]|$)|髪|前髪/.test(combined)) {
    return "hair";
  }
  if (/(?:^|[^a-z])(skin|body|hada)(?:[^a-z]|$)|肌|素体/.test(combined)) {
    return "skin";
  }
  return "cloth";
}

export function isWuWaBangsMaterial(
  materialName: string,
  stem: string | null
): boolean {
  const combined = `${materialName} ${stem ?? ""}`.toLowerCase();
  return /(?:^|[^a-z])(bangs|bang|fringe|maegami)(?:[^a-z]|$)|前髪|刘海/.test(
    combined
  );
}

export function isWuWaMouthInteriorMaterial(materialName: string): boolean {
  const matLower = materialName.trim().toLowerCase();
  return /(?:^|[^a-z])(mouthin|mouth_in|teeth|tooth|tongue|she|kou)(?:[^a-z]|$)|口内|歯|舌/.test(
    matLower
  );
}

export function isWuWaEyeThroughHairMaterial(
  materialName: string,
  stem: string | null
): boolean {
  const matLower = materialName.trim().toLowerCase();
  const stemLower = (stem ?? "").toLowerCase();
  // Exclude sclera/eyewhite and parked morph overlays (e.g. yan.png / eye +) so bangs don't get grey/white patches.
  if (
    stemLower === "yan" ||
    /(?:^|[^a-z])(eyewhite|sclera|bai\d*|cheek|face\+|bqb)(?:[^a-z]|$)|白目|^白$/.test(
      matLower
    )
  ) {
    return false;
  }
  if (
    /(?:^|[^a-z])(eye|iris|pupil|eyebrow|brow|eyelash|lash|mei|jie)(?:[^a-z]|$)|瞳|眉|まつ毛/.test(
      matLower
    )
  ) {
    return true;
  }
  if (/(?:^|[^a-z])(eyehi|eye_d)(?:[^a-z]|$)/.test(stemLower)) {
    return true;
  }
  return false;
}

function findMatchingAuxEntry(
  auxTextures: readonly AuxTextureEntry[],
  stem: string | null,
  slot: AuxTextureSlot
): AuxTextureEntry | null {
  if (stem) {
    const stemLower = stem.toLowerCase();
    const exactPrefix = `${stemLower}_`;
    const direct = auxTextures.find(
      (entry) =>
        entry.slot === slot && entry.filename.toLowerCase().startsWith(exactPrefix)
    );
    if (direct) return direct;

    // Handle numbered diffuse variants such as Up02 matching Up_N / Up_ID.
    const baseStem = stemLower.replace(/\d+$/, "");
    if (baseStem !== stemLower && baseStem.length > 2) {
      const basePrefix = `${baseStem}_`;
      const fallback = auxTextures.find(
        (entry) =>
          entry.slot === slot && entry.filename.toLowerCase().startsWith(basePrefix)
      );
      if (fallback) return fallback;
    }
  }

  // Skin LUTs are often shared character-wide (e.g. T_R2T1YangyangMd10011_Skin.png).
  if (slot === "skinLut") {
    return auxTextures.find((entry) => entry.slot === "skinLut") ?? null;
  }

  return null;
}

/**
 * Resolves and caches UE4 auxiliary shading textures (AONMPB/extra) for a
 * character's MMD materials using the catalog's auxTextures manifest.
 */
export class WuWaAuxTextureResolver {
  private readonly _scene: Scene;
  private readonly _modelRootUrl: string;
  private readonly _auxTextures: readonly AuxTextureEntry[];
  private readonly _cache = new Map<string, Texture>();

  public constructor(
    scene: Scene,
    entry: CharacterCatalogEntry,
    modelRootUrl: string
  ) {
    this._scene = scene;
    this._modelRootUrl = modelRootUrl.endsWith("/")
      ? modelRootUrl
      : `${modelRootUrl}/`;
    this._auxTextures = entry.auxTextures ?? [];
  }

  private _getOrLoad(aux: AuxTextureEntry | null): Texture | null {
    if (!aux) return null;
    const url = `${this._modelRootUrl}${encodeRelativePath(aux.relativePath)}`;
    const existing = this._cache.get(url);
    if (existing) return existing;

    // babylon-mmd loads PMX diffuse textures with invertY=true, so aux maps must match.
    // Keep isBlocking=false so large 2K/4K aux maps never stall or hide submeshes while decoding.
    const tex = new Texture(
      url,
      this._scene,
      false,
      true,
      Texture.BILINEAR_SAMPLINGMODE
    );
    tex.isBlocking = false;
    tex.name = aux.filename;
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    if (aux.slot === "skinLut") {
      tex.wrapU = Texture.CLAMP_ADDRESSMODE;
      tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    }
    this._cache.set(url, tex);
    return tex;
  }

  public resolveForMaterial(material: MmdStandardMaterial): DiscoveredAuxMaps {
    const stem = extractDiffuseStem(material);
    const category = classifyWuWaMaterial(material.name, stem);

    const normalEntry = findMatchingAuxEntry(this._auxTextures, stem, "normal");
    const idEntry = findMatchingAuxEntry(this._auxTextures, stem, "id");
    const hairMaskEntry = findMatchingAuxEntry(
      this._auxTextures,
      stem,
      "hairMask"
    );
    const lightDetailEntry = findMatchingAuxEntry(
      this._auxTextures,
      stem,
      "lightDetail"
    );
    const skinLutEntry = findMatchingAuxEntry(
      this._auxTextures,
      stem,
      "skinLut"
    );
    const hetEntry = findMatchingAuxEntry(this._auxTextures, stem, "het");

    return {
      category,
      isBangs: isWuWaBangsMaterial(material.name, stem),
      isEyeThroughHair: isWuWaEyeThroughHairMaterial(material.name, stem),
      isMouthInterior: isWuWaMouthInteriorMaterial(material.name),
      stem,
      normal: this._getOrLoad(normalEntry),
      id: this._getOrLoad(idEntry),
      hairMask: this._getOrLoad(hairMaskEntry),
      lightDetail: this._getOrLoad(lightDetailEntry),
      skinLut: this._getOrLoad(skinLutEntry),
      het: this._getOrLoad(hetEntry),
    };
  }

  public getLoadedTextures(): Texture[] {
    return Array.from(this._cache.values());
  }
}
