import type { ClipCategory } from "../../src/types/catalog.ts";

export type { ClipCategory };

export const CLIP_CATEGORY_ORDER: readonly ClipCategory[] = [
  "idle",
  "walk",
  "run",
  "emote",
  "combat",
  "other",
];

const FRAGMENT_RE =
  /(?:^|[_-])(?:start|end|in|out|additive|add|cam|camera|weapon|face|facial|eye|lip|mouth|montage)(?:[_-]|$)/i;

const IDLE_RE =
  /(?:^|[_-])(?:idle|stand|wait|lobby|uiteam|dialog_state_idle|n_idle|a_idle)(?:[_-\d]|$)/i;
const WALK_RE = /(?:^|[_-])(?:walk|jog|stroll|move_walk)(?:[_-\d]|$)/i;
const RUN_RE = /(?:^|[_-])(?:run|sprint|dash|rush)(?:[_-\d]|$)/i;
const EMOTE_RE =
  /(?:^|[_-])(?:emote|dance|wave|cheer|greet|happy|laugh|shy|clap|pose|victory|win|gacha|show|talk|dialog|sit|sleep|eat|photo|interact|social|hobby|touch|reaction)(?:[_-\d]|$)/i;
const COMBAT_RE =
  /(?:^|[_-])(?:attack|atk|combo|skill|ult|ultimate|combat|battle|fight|hit|dodge|evade|guard|block|jump|cast|shoot|slash|plunge|normal_0|power_attack)(?:[_-\d]|$)/i;

export function slugifyClipName(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "clip";
}

export function classifyClipCategory(rawName: string): ClipCategory {
  const name = rawName.trim();
  if (!name) return "other";
  if (WALK_RE.test(name)) return "walk";
  if (RUN_RE.test(name)) return "run";
  if (COMBAT_RE.test(name)) return "combat";
  if (EMOTE_RE.test(name)) return "emote";
  if (IDLE_RE.test(name)) return "idle";
  return "other";
}

export function formatClipDisplayName(
  rawName: string,
  category?: ClipCategory
): string {
  let cleaned = rawName
    .replace(/^A_actor_[a-z0-9]+_/i, "")
    .replace(/^[A-Za-z0-9]+_(?=(?:N|A|Dialog|Walk|Run|Skill|Attack|Emote))/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!cleaned) {
    cleaned = category ? `${category} clip` : "Clip";
  }
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function scorePrimaryIdle(name: string, loop?: boolean): number {
  let score = loop ? 10 : 0;
  if (/uiteam_idle_01/i.test(name)) score += 100;
  else if (/dialog_state_idle_loop/i.test(name)) score += 80;
  else if (/_n_idle$/i.test(name)) score += 90;
  else if (/_dialog_idle$/i.test(name)) score += 75;
  else if (/_idle_loop/i.test(name)) score += 60;
  else if (/idle/i.test(name)) score += 30;
  if (FRAGMENT_RE.test(name)) score -= 50;
  return score;
}

export interface SelectedClip<T> {
  item: T;
  category: ClipCategory;
  isPrimaryIdle: boolean;
  slug: string;
}

export function selectCategorizedClips<
  T extends { name: string; loop?: boolean },
>(
  items: readonly T[],
  options?: { maxPerCategory?: number; includeAll?: boolean }
): SelectedClip<T>[] {
  const maxPerCategory = options?.includeAll
    ? Number.POSITIVE_INFINITY
    : Math.max(1, options?.maxPerCategory ?? 2);

  const grouped = new Map<ClipCategory, T[]>();
  for (const cat of CLIP_CATEGORY_ORDER) {
    grouped.set(cat, []);
  }

  for (const item of items) {
    const cat = classifyClipCategory(item.name);
    grouped.get(cat)!.push(item);
  }

  // Pick primary idle first across all idle entries
  const idlePool = grouped.get("idle") ?? [];
  let primaryIdleItem: T | null = null;
  if (idlePool.length > 0) {
    const sortedIdles = [...idlePool].sort(
      (a, b) => scorePrimaryIdle(b.name, b.loop) - scorePrimaryIdle(a.name, a.loop)
    );
    primaryIdleItem = sortedIdles[0];
  }

  const selected: SelectedClip<T>[] = [];
  const usedSlugs = new Set<string>();

  const pushEntry = (
    item: T,
    category: ClipCategory,
    isPrimaryIdle: boolean
  ) => {
    const baseSlug = isPrimaryIdle
      ? "idle"
      : slugifyClipName(
          item.name
            .replace(/^A_actor_[a-z0-9]+_/i, "")
            .replace(/^(?:idle|walk|run|emote|combat)[_-]/i, "")
        );
    const rawSlug = isPrimaryIdle ? "idle" : `${category}-${baseSlug}`;
    let finalSlug = rawSlug;
    let suffix = 2;
    while (usedSlugs.has(finalSlug)) {
      finalSlug = `${rawSlug}-${suffix++}`;
    }
    usedSlugs.add(finalSlug);
    selected.push({ item, category, isPrimaryIdle, slug: finalSlug });
  };

  if (primaryIdleItem) {
    pushEntry(primaryIdleItem, "idle", true);
  }

  for (const cat of ["idle", "walk", "run", "emote", "combat"] as const) {
    const pool = grouped.get(cat) ?? [];
    if (pool.length === 0) continue;

    // Prefer non-fragment clips unless only fragments exist
    const clean = pool.filter((x) => !FRAGMENT_RE.test(x.name));
    const candidates = clean.length > 0 ? clean : pool;

    const sorted = [...candidates].sort((a, b) => {
      if (cat === "idle" || cat === "walk" || cat === "run") {
        const loopDiff = Number(Boolean(b.loop)) - Number(Boolean(a.loop));
        if (loopDiff !== 0) return loopDiff;
      }
      return a.name.localeCompare(b.name);
    });

    let countForCat = cat === "idle" && primaryIdleItem ? 1 : 0;
    for (const item of sorted) {
      if (item === primaryIdleItem) continue;
      if (countForCat >= maxPerCategory) break;
      pushEntry(item, cat, false);
      countForCat++;
    }
  }

  if (options?.includeAll) {
    for (const item of grouped.get("other") ?? []) {
      pushEntry(item, "other", false);
    }
  }

  return selected;
}
