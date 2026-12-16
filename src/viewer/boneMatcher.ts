export interface NamedBoneLike {
  readonly name: string;
}

function stripBonePrefix(name: string): string {
  // Strips character/rig prefixes such as "Verna-Head" -> "head",
  // "mixamorig:Head" -> "head", "Bip001_Head" -> "head".
  return name
    .replace(/^[A-Za-z0-9_]+[-:]/, "")
    .trim()
    .toLowerCase();
}

/**
 * Finds a bone by exact name, case-insensitive name, or prefix-stripped name
 * (handling Mongil `<CharName>-Head`, `<CharName>-Spine2`, `<CharName>-L-Hand`, etc.).
 */
export function findNamedBone<T extends NamedBoneLike>(
  bones: readonly T[],
  candidates: readonly string[]
): T | null {
  for (const candidate of candidates) {
    const exact = bones.find((b) => b.name === candidate);
    if (exact) return exact;
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const ci = bones.find((b) => b.name.toLowerCase() === lower);
    if (ci) return ci;
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const stripped = bones.find((b) => stripBonePrefix(b.name) === lower);
    if (stripped) return stripped;
  }

  return null;
}
