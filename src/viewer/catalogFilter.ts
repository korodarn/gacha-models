import type { CharacterCatalogEntry, VariantCatalogEntry } from "../types/catalog";

const GAME_SEARCH_ALIASES: Record<string, string> = {
  wuwa: "wuwa wuthering waves",
  nte: "nte neverness to everness",
  mongil: "mongil mongil stardive star dive",
  ake: "ake arknights endfield",
};

export interface CharacterCardVariantOption {
  key: string;
  variantId: string;
  label: string;
  kind: "skin" | "variant";
  entry: CharacterCatalogEntry;
}

export interface CharacterCardGroup {
  base: CharacterCatalogEntry;
  variants: CharacterCardVariantOption[];
}

function formatSkinLabel(baseName: string, skinEntry: CharacterCatalogEntry): string {
  const baseLower = baseName.toLowerCase();
  const skinLower = skinEntry.name.toLowerCase();
  if (skinLower.startsWith(baseLower) && skinEntry.name.length > baseName.length) {
    const suffix = skinEntry.name.slice(baseName.length).trim();
    if (suffix) return suffix;
  }
  return skinEntry.name;
}

/**
 * Groups catalog entries into base/primary characters with their skins and
 * approved disk variants attached for per-card selection.
 */
export function buildBaseCharacterGroups(
  catalog: readonly CharacterCatalogEntry[],
  variantsIndex: readonly VariantCatalogEntry[]
): CharacterCardGroup[] {
  const baseEntries = catalog.filter((entry) => !entry.isSkin);
  const baseNameKeys = new Set(
    baseEntries.map((b) => `${b.game}:${b.name.toLowerCase()}`)
  );

  // Preserve orphan skins if their base character is not in catalog.json.
  const primaryEntries = [
    ...baseEntries,
    ...catalog.filter((entry) => {
      if (!entry.isSkin) return false;
      const baseName = (entry.baseCharacterName ?? entry.name).toLowerCase();
      return !baseNameKeys.has(`${entry.game}:${baseName}`);
    }),
  ];

  return primaryEntries.map((base) => {
    const variants: CharacterCardVariantOption[] = [];
    const baseNameLower = (base.baseCharacterName ?? base.name).toLowerCase();

    for (const c of catalog) {
      if (c.id === base.id || !c.isSkin) continue;
      if (
        c.game === base.game &&
        c.baseCharacterName?.toLowerCase() === baseNameLower
      ) {
        variants.push({
          key: `skin:${c.id}`,
          variantId: c.id,
          label: formatSkinLabel(base.name, c),
          kind: "skin",
          entry: c,
        });
      }
    }

    for (const v of variantsIndex) {
      if (v.status && v.status !== "approved") continue;
      const matchesChar =
        v.characterId === base.id ||
        (v.game === base.game && v.slug === base.slug);
      if (!matchesChar) continue;
      variants.push({
        key: `variant:${v.variantId}`,
        variantId: v.variantId,
        label: v.name,
        kind: "variant",
        entry: {
          ...base,
          name: `${base.name} [${v.name}]`,
          format: v.format,
          modelPath: v.modelPath,
        },
      });
    }

    return { base, variants };
  });
}

/**
 * Filters character groups by whitespace-separated tokens, requiring every token
 * to match at least one field (game, name, element, weapon, format, or variant).
 */
export function filterCharacterGroups(
  groups: readonly CharacterCardGroup[],
  rawQuery: string
): CharacterCardGroup[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [...groups];

  return groups.filter(({ base, variants }) => {
    const gameAlias = GAME_SEARCH_ALIASES[base.game] ?? base.game;
    const haystack = [
      base.id,
      base.game,
      gameAlias,
      base.slug,
      base.name,
      base.element,
      base.weaponType,
      base.format,
      ...variants.flatMap((v) => [v.label, v.entry.name, v.entry.slug]),
    ]
      .join(" ")
      .toLowerCase();

    return tokens.every((token) => haystack.includes(token));
  });
}
