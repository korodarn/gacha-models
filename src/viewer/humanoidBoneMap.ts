const MMD_TO_HUMANOID_KEY: Record<string, string> = {
  全ての親: "root",
  センター: "pelvis",
  グルーブ: "pelvis",
  腰: "pelvis",
  下半身: "pelvis",
  上半身: "spine",
  上半身2: "spine2",
  首: "neck",
  頭: "head",
  左肩: "l_clavicle",
  左腕: "l_upperarm",
  左ひじ: "l_forearm",
  左手首: "l_hand",
  左親指０: "l_finger0",
  左親指１: "l_finger01",
  左親指２: "l_finger02",
  左人指１: "l_finger1",
  左人指２: "l_finger11",
  左人指３: "l_finger12",
  左中指１: "l_finger2",
  左中指２: "l_finger21",
  左中指３: "l_finger22",
  左薬指１: "l_finger3",
  左薬指２: "l_finger31",
  左薬指３: "l_finger32",
  左小指１: "l_finger4",
  左小指２: "l_finger41",
  左小指３: "l_finger42",
  右肩: "r_clavicle",
  右腕: "r_upperarm",
  右ひじ: "r_forearm",
  右手首: "r_hand",
  右親指０: "r_finger0",
  右親指１: "r_finger01",
  右親指２: "r_finger02",
  右人指１: "r_finger1",
  右人指２: "r_finger11",
  右人指３: "r_finger12",
  右中指１: "r_finger2",
  右中指２: "r_finger21",
  右中指３: "r_finger22",
  右薬指１: "r_finger3",
  右薬指２: "r_finger31",
  右薬指３: "r_finger32",
  右小指１: "r_finger4",
  右小指２: "r_finger41",
  右小指３: "r_finger42",
  左足: "l_thigh",
  左ひざ: "l_calf",
  左足首: "l_foot",
  左つま先: "l_toe0",
  右足: "r_thigh",
  右ひざ: "r_calf",
  右足首: "r_foot",
  右つま先: "r_toe0",
};

const ALIAS_TO_HUMANOID_KEY: Record<string, string> = {
  root: "root",
  hips: "pelvis",
  pelvis: "pelvis",
  bip001: "bip001",
  spine: "spine",
  spine01: "spine",
  spine_01: "spine",
  spine1: "spine1",
  spine_02: "spine1",
  spine2: "spine2",
  spine_03: "spine2",
  chest: "spine2",
  upperchest: "spine2",
  neck: "neck",
  neck_01: "neck",
  head: "head",
  head_01: "head",
  leftshoulder: "l_clavicle",
  shoulder_l: "l_clavicle",
  clavicle_l: "l_clavicle",
  leftarm: "l_upperarm",
  leftupperarm: "l_upperarm",
  upperarm_l: "l_upperarm",
  leftforearm: "l_forearm",
  leftlowerarm: "l_forearm",
  lowerarm_l: "l_forearm",
  lefthand: "l_hand",
  hand_l: "l_hand",
  rightshoulder: "r_clavicle",
  shoulder_r: "r_clavicle",
  clavicle_r: "r_clavicle",
  rightarm: "r_upperarm",
  rightupperarm: "r_upperarm",
  upperarm_r: "r_upperarm",
  rightforearm: "r_forearm",
  rightlowerarm: "r_forearm",
  lowerarm_r: "r_forearm",
  righthand: "r_hand",
  hand_r: "r_hand",
  leftupleg: "l_thigh",
  leftupperleg: "l_thigh",
  thigh_l: "l_thigh",
  leftleg: "l_calf",
  leftlowerleg: "l_calf",
  calf_l: "l_calf",
  leftfoot: "l_foot",
  foot_l: "l_foot",
  lefttoebase: "l_toe0",
  toe_l: "l_toe0",
  rightupleg: "r_thigh",
  rightupperleg: "r_thigh",
  thigh_r: "r_thigh",
  rightleg: "r_calf",
  rightlowerleg: "r_calf",
  calf_r: "r_calf",
  rightfoot: "r_foot",
  foot_r: "r_foot",
  righttoebase: "r_toe0",
  toe_r: "r_toe0",
};

/**
 * Normalizes humanoid bone names across AKE (`Bip001_L_UpperArm`),
 * Mongil (`Verna-L-UpperArm` / `Bip001-L-UpperArm`), Mixamo (`mixamorig:LeftArm`),
 * and Japanese MMD (`左腕`) into canonical lowercase keys.
 */
export function normalizeHumanoidBoneKey(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;

  const mmdHit = MMD_TO_HUMANOID_KEY[trimmed];
  if (mmdHit) return mmdHit;

  const lowerExact = trimmed.toLowerCase();
  if (lowerExact === "bip001") return "bip001";
  if (lowerExact === "root" || lowerExact.endsWith("_root")) return "root";

  let stripped = trimmed.replace(/^mixamorig:/i, "");
  if (/^Bip001/i.test(stripped)) {
    stripped = stripped
      .replace(/^Bip001[\s_-]*/i, "")
      .replace(
        /^([LR])(Clavicle|UpperArm|Forearm|Hand|Thigh|Calf|Foot|Toe\d*|Finger\d+)$/i,
        "$1_$2"
      );
  }
  if (stripped === trimmed && /^[A-Za-z0-9]+[-_]/.test(trimmed)) {
    const maybe = trimmed.replace(/^[A-Za-z0-9]+[-_]/, "");
    if (/^(?:pelvis|spine|neck|head|l[-_]|r[-_])/i.test(maybe)) {
      stripped = maybe;
    }
  }

  const normalized = stripped
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!normalized) return null;
  if (ALIAS_TO_HUMANOID_KEY[normalized]) {
    return ALIAS_TO_HUMANOID_KEY[normalized];
  }

  if (
    /^(?:pelvis|spine\d*|neck|head|l_clavicle|l_upperarm|l_forearm|l_hand|l_thigh|l_calf|l_foot|l_toe\d*|l_finger\d+|r_clavicle|r_upperarm|r_forearm|r_hand|r_thigh|r_calf|r_foot|r_toe\d*|r_finger\d+)$/.test(
      normalized
    )
  ) {
    return normalized;
  }

  return null;
}

export function buildTargetBoneIndex(
  nodes: readonly { name: string }[]
): Map<string, string> {
  const index = new Map<string, string>();
  for (const n of nodes) {
    const key = normalizeHumanoidBoneKey(n.name);
    if (key && !index.has(key)) {
      index.set(key, n.name);
    }
  }
  return index;
}

/**
 * Canonical humanoid parent chain used to reconstruct hierarchy when reading
 * rest transforms from flat legacy `.glb` clips (e.g., pre-P6 Mongil `idle.glb`).
 */
export const HUMANOID_PARENT_MAP: Record<string, string> = {
  bip001: "root",
  pelvis: "bip001",
  spine: "pelvis",
  spine1: "spine",
  spine2: "spine1",
  neck: "spine2",
  head: "neck",
  l_clavicle: "spine2",
  l_upperarm: "l_clavicle",
  l_forearm: "l_upperarm",
  l_hand: "l_forearm",
  l_finger0: "l_hand",
  l_finger01: "l_finger0",
  l_finger02: "l_finger01",
  l_finger1: "l_hand",
  l_finger11: "l_finger1",
  l_finger12: "l_finger11",
  l_finger2: "l_hand",
  l_finger21: "l_finger2",
  l_finger22: "l_finger21",
  l_finger3: "l_hand",
  l_finger31: "l_finger3",
  l_finger32: "l_finger31",
  l_finger4: "l_hand",
  l_finger41: "l_finger4",
  l_finger42: "l_finger41",
  r_clavicle: "spine2",
  r_upperarm: "r_clavicle",
  r_forearm: "r_upperarm",
  r_hand: "r_forearm",
  r_finger0: "r_hand",
  r_finger01: "r_finger0",
  r_finger02: "r_finger01",
  r_finger1: "r_hand",
  r_finger11: "r_finger1",
  r_finger12: "r_finger11",
  r_finger2: "r_hand",
  r_finger21: "r_finger2",
  r_finger22: "r_finger21",
  r_finger3: "r_hand",
  r_finger31: "r_finger3",
  r_finger32: "r_finger31",
  r_finger4: "r_hand",
  r_finger41: "r_finger4",
  r_finger42: "r_finger41",
  l_thigh: "pelvis",
  l_calf: "l_thigh",
  l_foot: "l_calf",
  l_toe0: "l_foot",
  r_thigh: "pelvis",
  r_calf: "r_thigh",
  r_foot: "r_calf",
  r_toe0: "r_foot",
};

/**
 * Reverse mapping from canonical humanoid keys to MMD PMX bone candidates.
 * `pelvis` prefers `センター` / `グルーブ` so hip rotation carries the whole body.
 */
export const HUMANOID_KEY_TO_MMD_CANDIDATES: Record<string, readonly string[]> = {
  pelvis: ["センター", "グルーブ", "下半身"],
  spine: ["上半身"],
  spine2: ["上半身2", "上半身"],
  neck: ["首"],
  head: ["頭"],
  l_clavicle: ["左肩"],
  l_upperarm: ["左腕"],
  l_forearm: ["左ひじ"],
  l_hand: ["左手首"],
  l_finger0: ["左親指０"],
  l_finger01: ["左親指１"],
  l_finger02: ["左親指２"],
  l_finger1: ["左人指１"],
  l_finger11: ["左人指２"],
  l_finger12: ["左人指３"],
  l_finger2: ["左中指１"],
  l_finger21: ["左中指２"],
  l_finger22: ["左中指３"],
  l_finger3: ["左薬指１"],
  l_finger31: ["左薬指２"],
  l_finger32: ["左薬指３"],
  l_finger4: ["左小指１"],
  l_finger41: ["左小指２"],
  l_finger42: ["左小指３"],
  r_clavicle: ["右肩"],
  r_upperarm: ["右腕"],
  r_forearm: ["右ひじ"],
  r_hand: ["右手首"],
  r_finger0: ["右親指０"],
  r_finger01: ["右親指１"],
  r_finger02: ["右親指２"],
  r_finger1: ["右人指１"],
  r_finger11: ["右人指２"],
  r_finger12: ["右人指３"],
  r_finger2: ["右中指１"],
  r_finger21: ["右中指２"],
  r_finger22: ["右中指３"],
  r_finger3: ["右薬指１"],
  r_finger31: ["右薬指２"],
  r_finger32: ["右薬指３"],
  r_finger4: ["右小指１"],
  r_finger41: ["右小指２"],
  r_finger42: ["右小指３"],
  l_thigh: ["左足"],
  l_calf: ["左ひざ"],
  l_foot: ["左足首"],
  l_toe0: ["左つま先"],
  r_thigh: ["右足"],
  r_calf: ["右ひざ"],
  r_foot: ["右足首"],
  r_toe0: ["右つま先"],
};

export function resolveMmdBoneNameForHumanoidKey(
  key: string,
  targetBoneNames: ReadonlySet<string>
): string | null {
  const candidates = HUMANOID_KEY_TO_MMD_CANDIDATES[key];
  if (!candidates) return null;
  for (const candidate of candidates) {
    if (targetBoneNames.has(candidate)) {
      return candidate;
    }
  }
  return null;
}
