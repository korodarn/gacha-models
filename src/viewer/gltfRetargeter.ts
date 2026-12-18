import { Animation } from "@babylonjs/core/Animations/animation";
import { AnimationGroup } from "@babylonjs/core/Animations/animationGroup";
import type { IAnimationKey } from "@babylonjs/core/Animations/animationKey";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Node } from "@babylonjs/core/node";
import type { Scene } from "@babylonjs/core/scene";
import type { MmdAnimation } from "babylon-mmd/esm/Loader/Animation/mmdAnimation";

import type { CharacterCatalogEntry } from "../types/catalog";
import {
  buildTargetBoneIndex,
  normalizeHumanoidBoneKey,
} from "./humanoidBoneMap";

export { buildTargetBoneIndex, normalizeHumanoidBoneKey };
export type GameId = CharacterCatalogEntry["game"];

export interface GltfRestNodeInfo {
  node: TransformNode;
  restLocalPos: Vector3;
  restLocalRot: Quaternion;
  restCharRot: Quaternion;
  invRestCharRot: Quaternion;
}

export interface GltfSkeletonRestSnapshot {
  rootNode: TransformNode;
  byName: Map<string, GltfRestNodeInfo>;
  byHumanoidKey: Map<string, GltfRestNodeInfo>;
  ordered: GltfRestNodeInfo[];
}

export function captureGltfRestSnapshot(
  rootNode: TransformNode,
  nodes: readonly TransformNode[]
): GltfSkeletonRestSnapshot {
  rootNode.computeWorldMatrix(true);
  const invRootWorld = Matrix.Invert(rootNode.getWorldMatrix());
  const tmpCharMat = new Matrix();
  const tmpScale = new Vector3();
  const tmpPos = new Vector3();

  const byName = new Map<string, GltfRestNodeInfo>();
  const byHumanoidKey = new Map<string, GltfRestNodeInfo>();
  const ordered: GltfRestNodeInfo[] = [];
  const seen = new Set<TransformNode>();

  for (const node of nodes) {
    if (!node.name || seen.has(node)) continue;
    seen.add(node);

    node.computeWorldMatrix(true);
    node.getWorldMatrix().multiplyToRef(invRootWorld, tmpCharMat);
    const charRot = Quaternion.Identity();
    tmpCharMat.decompose(tmpScale, charRot, tmpPos);
    charRot.normalize();

    const localRot = (
      node.rotationQuaternion?.clone() ?? Quaternion.FromEulerVector(node.rotation)
    ).normalize();
    if (!node.rotationQuaternion) {
      node.rotationQuaternion = localRot.clone();
    }

    const info: GltfRestNodeInfo = {
      node,
      restLocalPos: node.position.clone(),
      restLocalRot: localRot,
      restCharRot: charRot,
      invRestCharRot: Quaternion.Inverse(charRot),
    };
    ordered.push(info);
    if (!byName.has(node.name)) {
      byName.set(node.name, info);
    }
    const hKey = normalizeHumanoidBoneKey(node.name);
    if (hKey && !byHumanoidKey.has(hKey)) {
      byHumanoidKey.set(hKey, info);
    }
  }

  return { rootNode, byName, byHumanoidKey, ordered };
}

export function restoreGltfRestPose(
  snapshot: GltfSkeletonRestSnapshot,
  excludedNames?: ReadonlySet<string>
): void {
  for (const info of snapshot.ordered) {
    if (excludedNames?.has(info.node.name)) continue;
    info.node.position.copyFrom(info.restLocalPos);
    if (!info.node.rotationQuaternion) {
      info.node.rotationQuaternion = info.restLocalRot.clone();
    } else {
      info.node.rotationQuaternion.copyFrom(info.restLocalRot);
    }
  }
}

function detectClipSourceGame(srcGroup: AnimationGroup): GameId {
  for (const ta of srcGroup.targetedAnimations) {
    const name = (ta.target as { name?: string } | null)?.name ?? "";
    if (/^Bip001_/i.test(name) || /^face_Head$/i.test(name)) return "ake";
    if (
      /-Pelvis$/i.test(name) ||
      /-UpperArm$/i.test(name) ||
      /_Root$/i.test(name) ||
      /^Bip001-/i.test(name)
    ) {
      return "mongil";
    }
  }
  return "ake";
}

function findSnapshotTarget(
  srcName: string,
  snapshot: GltfSkeletonRestSnapshot,
  allowHumanoidFallback: boolean
): GltfRestNodeInfo | null {
  const exact = snapshot.byName.get(srcName);
  if (exact) return exact;
  if (!allowHumanoidFallback) return null;
  const hKey = normalizeHumanoidBoneKey(srcName);
  if (!hKey) return null;
  return snapshot.byHumanoidKey.get(hKey) ?? null;
}

function collectClipRestTransforms(
  scene: Scene,
  clipRootNodes: readonly Node[],
  sourceGame: GameId
): {
  byName: Map<string, { charRot: Quaternion; localRot: Quaternion }>;
  isFlatSource: boolean;
} {
  const scratchRoot = new TransformNode("__retarget_src_probe", scene);
  scratchRoot.rotation.y = sourceGame === "mongil" ? -Math.PI / 2 : Math.PI;
  const prevParents = new Map<TransformNode, Node | null>();
  const topNodes: TransformNode[] = [];

  for (const node of clipRootNodes) {
    if (node instanceof TransformNode && !node.parent) {
      prevParents.set(node, node.parent);
      node.parent = scratchRoot;
      topNodes.push(node);
    }
  }

  scratchRoot.computeWorldMatrix(true);
  const byName = new Map<string, { charRot: Quaternion; localRot: Quaternion }>();
  const tmpScale = new Vector3();
  const tmpPos = new Vector3();
  let flatHumanoidRoots = 0;

  const visit = (node: Node) => {
    if (node instanceof TransformNode) {
      node.computeWorldMatrix(true);
      const charRot = Quaternion.Identity();
      node.getWorldMatrix().decompose(tmpScale, charRot, tmpPos);
      charRot.normalize();
      const localRot = (
        node.rotationQuaternion?.clone() ??
        Quaternion.FromEulerVector(node.rotation)
      ).normalize();
      if (node.name && !byName.has(node.name)) {
        byName.set(node.name, { charRot, localRot });
      }
      if (node.parent === scratchRoot) {
        const hk = normalizeHumanoidBoneKey(node.name);
        if (hk && hk !== "root" && hk !== "bip001") {
          flatHumanoidRoots++;
        }
      }
    }
    for (const child of node.getChildren(undefined, true)) {
      visit(child);
    }
  };

  for (const top of topNodes) {
    visit(top);
  }

  for (const top of topNodes) {
    top.parent = prevParents.get(top) ?? null;
  }
  scratchRoot.dispose(false, false);

  return {
    byName,
    isFlatSource: flatHumanoidRoots >= 2,
  };
}

export function retargetGltfAnimationGroup(options: {
  scene: Scene;
  srcGroup: AnimationGroup;
  clipRootNodes: readonly Node[];
  targetSnapshot: GltfSkeletonRestSnapshot;
  targetGame: GameId;
  sourceGame?: GameId;
  faceBoneSet: ReadonlySet<string>;
  name: string;
  isExactSameCharacter: boolean;
}): {
  group: AnimationGroup;
  matchedBones: number;
  mode: "native" | "same-game" | "cross-game";
} {
  const {
    scene,
    srcGroup,
    clipRootNodes,
    targetSnapshot,
    targetGame,
    faceBoneSet,
    name,
    isExactSameCharacter,
  } = options;

  if (isExactSameCharacter) {
    let matchedBones = 0;
    const seen = new Set<string>();
    const group = srcGroup.clone(
      name,
      (oldTarget) => {
        const tName = (oldTarget as { name?: string } | null)?.name;
        if (!tName || faceBoneSet.has(tName)) return null;
        const info = targetSnapshot.byName.get(tName);
        if (!info) return null;
        if (!seen.has(tName)) {
          seen.add(tName);
          matchedBones++;
        }
        return info.node;
      },
      true
    );
    return { group, matchedBones, mode: "native" };
  }

  const resolvedSourceGame = options.sourceGame ?? detectClipSourceGame(srcGroup);
  const isCrossGame = resolvedSourceGame !== targetGame;
  const mode = isCrossGame ? "cross-game" : "same-game";

  const srcRest = isCrossGame
    ? collectClipRestTransforms(scene, clipRootNodes, resolvedSourceGame)
    : null;

  // Verified Mongil <-> AKE child-bone basis offset around vertical Y
  const flatBasisDelta =
    resolvedSourceGame === "mongil" && targetGame === "ake"
      ? Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2)
      : resolvedSourceGame === "ake" && targetGame === "mongil"
        ? Quaternion.RotationAxis(Vector3.Up(), -Math.PI / 2)
        : Quaternion.Identity();
  const invFlatBasisDelta = Quaternion.Inverse(flatBasisDelta);

  const srcPelvisHeight =
    srcRest?.byName.get("Bip001")?.localRot ? undefined : undefined;
  void srcPelvisHeight;

  const group = new AnimationGroup(name, scene);
  const matchedSet = new Set<string>();

  for (const ta of srcGroup.targetedAnimations) {
    const srcTarget = ta.target as { name?: string } | null;
    const srcName = srcTarget?.name;
    if (!srcName || faceBoneSet.has(srcName)) continue;

    const dstInfo = findSnapshotTarget(srcName, targetSnapshot, true);
    if (!dstInfo || faceBoneSet.has(dstInfo.node.name)) continue;

    const hKey = normalizeHumanoidBoneKey(srcName);
    const prop = ta.animation.targetProperty;

    if (prop === "position") {
      // Only allow root/pelvis position on same-game retargeting; skip non-root
      // translations so differing limb bone lengths never stretch meshes.
      if (isCrossGame || (hKey !== "bip001" && hKey !== "pelvis")) {
        continue;
      }
    } else if (prop !== "rotationQuaternion") {
      continue;
    }

    const clonedAnim = ta.animation.clone();
    if (prop === "rotationQuaternion" && isCrossGame && srcRest) {
      const srcInfo = srcRest.byName.get(srcName);
      let qPre = Quaternion.Identity();
      let qPost = Quaternion.Identity();

      if (srcRest.isFlatSource && hKey !== "bip001" && hKey !== "pelvis" && hKey !== "root") {
        qPre = invFlatBasisDelta;
        qPost = flatBasisDelta;
      } else if (srcInfo) {
        const c = Quaternion.Inverse(dstInfo.restCharRot).multiply(srcInfo.charRot);
        qPre = dstInfo.restLocalRot
          .multiply(c)
          .multiply(Quaternion.Inverse(srcInfo.localRot));
        qPost = Quaternion.Inverse(c);
      }

      const srcKeys = ta.animation.getKeys();
      let prevQ: Quaternion | null = null;
      const nextKeys: IAnimationKey[] = srcKeys.map((k) => {
        const rawVal = k.value as Quaternion;
        const srcQ = new Quaternion(rawVal.x, rawVal.y, rawVal.z, rawVal.w);
        const dstQ = qPre.multiply(srcQ).multiply(qPost);
        dstQ.normalize();
        if (prevQ && Quaternion.Dot(dstQ, prevQ) < 0) {
          dstQ.scaleInPlace(-1);
        }
        prevQ = dstQ;
        return {
          frame: k.frame,
          value: dstQ,
        };
      });
      clonedAnim.setKeys(nextKeys);
    }

    group.addTargetedAnimation(clonedAnim, dstInfo.node);
    matchedSet.add(dstInfo.node.name);
  }

  return { group, matchedBones: matchedSet.size, mode };
}

/**
 * Retargets a parsed MMD `.vmd` / `.bvmd` animation onto a glTF character
 * skeleton using character-space quaternion conjugation per humanoid bone.
 */
export function retargetMmdAnimationToGltf(options: {
  scene: Scene;
  mmdAnimation: MmdAnimation;
  targetSnapshot: GltfSkeletonRestSnapshot;
  faceBoneSet: ReadonlySet<string>;
  name: string;
}): { group: AnimationGroup; matchedBones: number } {
  const { scene, mmdAnimation, targetSnapshot, faceBoneSet, name } = options;
  const group = new AnimationGroup(name, scene);
  const matchedSet = new Set<string>();

  const processTrack = (
    trackName: string,
    frameNumbers: Uint32Array,
    rotations: Float32Array
  ) => {
    const hKey = normalizeHumanoidBoneKey(trackName);
    if (!hKey || hKey === "root") return;

    const dstInfo = targetSnapshot.byHumanoidKey.get(hKey);
    if (!dstInfo || faceBoneSet.has(dstInfo.node.name)) return;
    if (matchedSet.has(dstInfo.node.name)) return;

    const count = frameNumbers.length;
    if (count === 0) return;

    const anim = new Animation(
      `${name}_${dstInfo.node.name}_rot`,
      "rotationQuaternion",
      30,
      Animation.ANIMATIONTYPE_QUATERNION,
      Animation.ANIMATIONLOOPMODE_CYCLE
    );

    const keys: IAnimationKey[] = new Array(count);
    let prevQ: Quaternion | null = null;
    for (let i = 0; i < count; i++) {
      const base = i * 4;
      const qMmd = new Quaternion(
        rotations[base + 0],
        rotations[base + 1],
        rotations[base + 2],
        rotations[base + 3]
      );
      qMmd.normalize();
      const qChar = dstInfo.invRestCharRot.multiply(qMmd).multiply(dstInfo.restCharRot);
      const qLocal = dstInfo.restLocalRot.multiply(qChar);
      qLocal.normalize();
      if (prevQ && Quaternion.Dot(qLocal, prevQ) < 0) {
        qLocal.scaleInPlace(-1);
      }
      prevQ = qLocal;
      keys[i] = {
        frame: frameNumbers[i],
        value: qLocal,
      };
    }

    anim.setKeys(keys);
    group.addTargetedAnimation(anim, dstInfo.node);
    matchedSet.add(dstInfo.node.name);
  };

  for (const track of mmdAnimation.boneTracks) {
    processTrack(track.name, track.frameNumbers, track.rotations);
  }
  for (const track of mmdAnimation.movableBoneTracks) {
    processTrack(track.name, track.frameNumbers, track.rotations);
  }

  return { group, matchedBones: matchedSet.size };
}
