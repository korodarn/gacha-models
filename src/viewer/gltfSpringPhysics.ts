import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

const SECONDARY_BONE_RE =
  /(?:^|[^a-z])(?:hair|skirt|cloth|coat|strap|ribbon|braid|ear|tail|cape|sleeve|bow|scarf|tie|bell|pendant|yifu|piaodai|pifeng|xiong|bust|breast|mune|boob|oppai)(?:[^a-z]|$)|spring_/i;
const BUST_BONE_RE = /(?:^|[^a-z])(?:xiong|bust|breast|mune|boob|oppai)(?:[^a-z]|$)/i;
const EXCLUDE_BONE_RE =
  /^(?:bip001[-_]|face|eye|lip|brow|nose|tooth|jaw|tongue|head|neck|spine|pelvis|root|s_actor_)/i;

interface SpringBoneItem {
  node: TransformNode;
  chainGain: number;
  isBust: boolean;
  restQuat: Quaternion;
  savedBaseQuat: Quaternion;
  hasAppliedAdditive: boolean;
}

function estimateChainGain(name: string): number {
  const match = name.match(/(?:_|-)0?(\d+)(?:_|$)/);
  if (!match) return 1.0;
  const idx = parseInt(match[1], 10);
  if (!Number.isFinite(idx) || idx <= 1) return 0.75;
  return Math.min(1.65, 0.75 + (idx - 1) * 0.22);
}

/**
 * Lightweight spring-pendulum secondary motion solver for glTF hair, coat,
 * skirt, ribbon, and sleeve bones driven by root translation and rotation inertia.
 */
export class GltfSpringPhysics {
  private readonly _rootNode: TransformNode;
  private readonly _bones: SpringBoneItem[] = [];
  private _enabled = false;
  private _initialized = false;

  private readonly _prevPos = new Vector3();
  private _prevYaw = 0;
  private readonly _tmpPos = new Vector3();
  private readonly _tmpRot = new Quaternion();
  private readonly _tmpScale = new Vector3();
  private readonly _tmpDeltaWorld = new Vector3();
  private readonly _tmpDeltaLocal = new Vector3();
  private readonly _tmpInvRoot = new Matrix();
  private readonly _tmpSwayQuat = new Quaternion();

  // Spring state (cloth/hair sway + bust jiggle)
  private _swayX = 0;
  private _swayZ = 0;
  private _velX = 0;
  private _velZ = 0;
  private _bustX = 0;
  private _bustY = 0;
  private _bustVelX = 0;
  private _bustVelY = 0;

  public constructor(
    rootNode: TransformNode,
    candidateNodes: readonly TransformNode[],
    excludedNames?: ReadonlySet<string>
  ) {
    this._rootNode = rootNode;
    const seen = new Set<string>();

    for (const node of candidateNodes) {
      if (!node.name || seen.has(node.name)) continue;
      if (excludedNames?.has(node.name)) continue;
      if (EXCLUDE_BONE_RE.test(node.name)) continue;
      if (!SECONDARY_BONE_RE.test(node.name)) continue;
      seen.add(node.name);
      const rq =
        node.rotationQuaternion?.clone() ??
        Quaternion.FromEulerVector(node.rotation);
      if (!node.rotationQuaternion) {
        node.rotationQuaternion = rq.clone();
      }
      this._bones.push({
        node,
        chainGain: estimateChainGain(node.name),
        isBust: BUST_BONE_RE.test(node.name),
        restQuat: rq,
        savedBaseQuat: rq.clone(),
        hasAppliedAdditive: false,
      });
    }
  }

  public get boneCount(): number {
    return this._bones.length;
  }

  public restoreBeforeAnimation(): void {
    for (const item of this._bones) {
      if (!item.hasAppliedAdditive) continue;
      if (!item.node.rotationQuaternion) {
        item.node.rotationQuaternion = item.savedBaseQuat.clone();
      } else {
        item.node.rotationQuaternion.copyFrom(item.savedBaseQuat);
      }
      item.hasAppliedAdditive = false;
    }
  }

  public clearSavedBase(): void {
    for (const item of this._bones) {
      item.hasAppliedAdditive = false;
    }
  }

  public setEnabled(enabled: boolean): void {
    this._enabled = enabled;
    if (!enabled) {
      this.restoreBeforeAnimation();
      this._swayX = 0;
      this._swayZ = 0;
      this._velX = 0;
      this._velZ = 0;
      this._bustX = 0;
      this._bustY = 0;
      this._bustVelX = 0;
      this._bustVelY = 0;
      this._initialized = false;
    }
  }

  /**
   * Steps spring integration and applies additive inertia sway onto each
   * secondary bone's current (post-animation) rotationQuaternion.
   */
  public stepAndApply(dtSec: number): void {
    if (!this._enabled || this._bones.length === 0) return;

    const dt = Math.min(Math.max(dtSec, 0.001), 0.05);
    this._rootNode.computeWorldMatrix(true);
    const rootWorld = this._rootNode.getWorldMatrix();
    rootWorld.decompose(this._tmpScale, this._tmpRot, this._tmpPos);
    const yaw = this._tmpRot.toEulerAngles().y;

    if (!this._initialized) {
      this._prevPos.copyFrom(this._tmpPos);
      this._prevYaw = yaw;
      this._initialized = true;
      return;
    }

    // Linear translation velocity in root-local space
    this._tmpPos.subtractToRef(this._prevPos, this._tmpDeltaWorld);
    this._prevPos.copyFrom(this._tmpPos);

    rootWorld.invertToRef(this._tmpInvRoot);
    Vector3.TransformNormalToRef(
      this._tmpDeltaWorld,
      this._tmpInvRoot,
      this._tmpDeltaLocal
    );

    // Angular yaw velocity
    let dYaw = yaw - this._prevYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this._prevYaw = yaw;

    const vx = this._tmpDeltaLocal.x / dt;
    const vy = this._tmpDeltaLocal.y / dt;
    const vz = this._tmpDeltaLocal.z / dt;
    const wYaw = dYaw / dt;

    // Convert motion inertia into target spring impulses (clamped for stability)
    const impulseZ = Math.max(-18, Math.min(18, -vx * 0.42 - wYaw * 2.2));
    const impulseX = Math.max(-18, Math.min(18, vz * 0.42 - vy * 0.35));

    const stiffness = 68;
    const damping = 8.5;

    // Cloth/hair pendulum spring
    const accX = impulseX - stiffness * this._swayX - damping * this._velX;
    const accZ = impulseZ - stiffness * this._swayZ - damping * this._velZ;

    this._velX += accX * dt;
    this._velZ += accZ * dt;
    this._swayX = Math.max(-0.42, Math.min(0.42, this._swayX + this._velX * dt));
    this._swayZ = Math.max(-0.42, Math.min(0.42, this._swayZ + this._velZ * dt));

    // Snappier bust jiggle spring (reacts to vertical bounce, translation, and yaw)
    const bustImpY = Math.max(-28, Math.min(28, -vy * 1.15 - vz * 0.65));
    const bustImpX = Math.max(-24, Math.min(24, -vx * 0.75 - wYaw * 3.0));
    const bustStiff = 145;
    const bustDamp = 6.2;

    const bustAccY = bustImpY - bustStiff * this._bustY - bustDamp * this._bustVelY;
    const bustAccX = bustImpX - bustStiff * this._bustX - bustDamp * this._bustVelX;

    this._bustVelY += bustAccY * dt;
    this._bustVelX += bustAccX * dt;
    this._bustY = Math.max(-0.34, Math.min(0.34, this._bustY + this._bustVelY * dt));
    this._bustX = Math.max(-0.28, Math.min(0.28, this._bustX + this._bustVelX * dt));

    const hasClothSway = Math.abs(this._swayX) >= 1e-4 || Math.abs(this._swayZ) >= 1e-4;
    const hasBustJiggle = Math.abs(this._bustY) >= 1e-4 || Math.abs(this._bustX) >= 1e-4;
    if (!hasClothSway && !hasBustJiggle) {
      return;
    }

    for (const item of this._bones) {
      if (item.isBust) {
        if (!hasBustJiggle) continue;
        Quaternion.RotationYawPitchRollToRef(
          this._bustX * 0.75,
          this._bustY,
          this._bustX * 0.35,
          this._tmpSwayQuat
        );
      } else {
        if (!hasClothSway) continue;
        const gain = item.chainGain;
        const sx = this._swayX * gain;
        const sz = this._swayZ * gain;
        Quaternion.RotationYawPitchRollToRef(
          sz * 0.35,
          sx,
          sz,
          this._tmpSwayQuat
        );
      }

      if (!item.node.rotationQuaternion) {
        item.node.rotationQuaternion = item.restQuat.clone();
      }
      item.savedBaseQuat.copyFrom(item.node.rotationQuaternion);
      item.node.rotationQuaternion.multiplyInPlace(this._tmpSwayQuat);
      item.hasAppliedAdditive = true;
    }
  }
}
