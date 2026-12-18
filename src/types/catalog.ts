export type AuxTextureSlot =
  | "normal"
  | "id"
  | "hairMask"
  | "het"
  | "lightDetail"
  | "skinLut"
  | "other";

export interface AuxTextureEntry {
  slot: AuxTextureSlot;
  /** Path relative to the character's model/ directory (e.g. "AONMPB/T_..._N.png"). */
  relativePath: string;
  filename: string;
}

export type ClipCategory = "idle" | "walk" | "run" | "emote" | "combat" | "other";

export interface CharacterClipEntry {
  id: string;
  name: string;
  category: ClipCategory;
  /** Path relative to GACHA_ASSETS_ROOT (e.g. "originals/ake/ardelia/clips/walk-01.glb"). */
  path: string;
  format: "glb" | "vmd" | "bvmd";
  loop?: boolean;
  durationSec?: number;
  sourceGame?: "wuwa" | "nte" | "ake" | "mongil";
}

export interface MotionIndexEntry {
  clipId: string;
  name: string;
  category: ClipCategory;
  format: "glb" | "vmd" | "bvmd";
  scope: "shared" | "character";
  path: string;
  characterId?: string;
  characterName?: string;
  sourceGame?: "wuwa" | "nte" | "ake" | "mongil";
  loop?: boolean;
  durationSec?: number;
}

export interface MotionsIndex {
  generatedAt: string;
  shared: MotionIndexEntry[];
  byCharacter: Record<string, MotionIndexEntry[]>;
  retargetableGlb: MotionIndexEntry[];
}

export interface CharacterCatalogEntry {
  id: string;
  upstreamId: number;
  game: "wuwa" | "nte" | "ake" | "mongil";
  slug: string;
  name: string;
  isSkin: boolean;
  baseCharacterName?: string;
  element: string;
  weaponType: string;
  gender: string;
  rarity: number;
  format: "pmx" | "bpmx" | "glb" | "gltf";
  /** Path relative to GACHA_ASSETS_ROOT (e.g. "originals/wuwa/yangyang/model/Yangyang.pmx"). */
  modelPath: string;
  /** Path relative to GACHA_ASSETS_ROOT (e.g. "originals/wuwa/yangyang/portrait.png"). */
  portraitPath?: string;
  /** Optional modular face SkeletalMesh (.glb/.gltf) relative to GACHA_ASSETS_ROOT (e.g. Mongil). */
  faceMeshPath?: string;
  /** Optional Warfarin/Endfield bone-driven face rig JSON relative to GACHA_ASSETS_ROOT. */
  faceRigPath?: string;
  /** Optional default looping idle clip (.glb) relative to GACHA_ASSETS_ROOT. */
  idleClipPath?: string;
  /** Optional categorized animation clips (.glb/.vmd/.bvmd) relative to GACHA_ASSETS_ROOT. */
  clips?: CharacterClipEntry[];
  auxTextures: AuxTextureEntry[];
  exception?: boolean;
  source: {
    repo: string;
    directory: string;
    pulledAt: string;
  };
}

export interface AssetCatalog {
  schemaVersion: 1;
  generatedAt: string;
  characters: CharacterCatalogEntry[];
}

export interface VariantCatalogEntry {
  variantId: string;
  characterId: string;
  game: string;
  slug: string;
  name: string;
  status: string;
  format: CharacterCatalogEntry["format"];
  modelPath: string;
  parentId?: string;
  requestId?: string;
  createdAt?: string;
  notes?: string;
}

export interface VariantsIndex {
  generatedAt: string;
  variants: VariantCatalogEntry[];
}
