import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";

import type { CharacterCatalogEntry } from "../types/catalog";

export type BackdropMode = "dark" | "light" | "transparent";
export type CameraPreset = "full" | "upper" | "face" | "reset";

export interface ModelStats {
  meshCount: number;
  vertexCount: number;
  materialCount: number;
  boneCount: number;
  morphCount: number;
  format: string;
  loadMs: number;
}

export interface CharacterBounds {
  min: Vector3;
  max: Vector3;
  center: Vector3;
  height: number;
}

export interface LoadedCharacterHandle {
  readonly entry: CharacterCatalogEntry;
  readonly rootNode: TransformNode;
  readonly meshes: AbstractMesh[];
  readonly stats: ModelStats;
  getBounds(): CharacterBounds;
  getBoneNames(): string[];
  getMorphNames(): string[];
  setWireframe(enabled: boolean): void;
  setOutlinesEnabled(enabled: boolean): void;
  dispose(): void;
}

export interface CharacterAdapter {
  readonly supportedFormats: readonly CharacterCatalogEntry["format"][];
  load(
    scene: Scene,
    entry: CharacterCatalogEntry,
    assetBaseUrl: string,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<LoadedCharacterHandle>;
}
