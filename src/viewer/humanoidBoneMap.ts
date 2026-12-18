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
  stripped = stripped.replace(/^Bip001[\s_-]+/i, "");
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
