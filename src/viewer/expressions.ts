import type { ExpressionPresetId } from "./types";

export interface ExpressionPresetDef {
  id: ExpressionPresetId;
  label: string;
  /** Candidate morph names per channel; the first match present on the model is used. */
  channels: Array<{
    candidates: readonly string[];
    weight: number;
  }>;
}

export const VOWEL_VISEMES = [
  { id: "a", label: "あ A", candidates: ["あ", "A", "a"] },
  { id: "i", label: "い I", candidates: ["い", "I", "i"] },
  { id: "u", label: "う U", candidates: ["う", "U", "u"] },
  { id: "e", label: "え E", candidates: ["え", "E", "e"] },
  { id: "o", label: "お O", candidates: ["お", "O", "o"] },
] as const;

export const EXPRESSION_PRESETS: readonly ExpressionPresetDef[] = [
  {
    id: "neutral",
    label: "Neutral",
    channels: [],
  },
  {
    id: "happy",
    label: "Happy",
    channels: [
      { candidates: ["笑い", "にこり", "笑顔", "にっこり", "Smile"], weight: 0.9 },
      { candidates: ["ワ", "あ", "口角上げ"], weight: 0.35 },
    ],
  },
  {
    id: "shy",
    label: "Shy",
    channels: [
      { candidates: ["照れ", "赤面", "Blush"], weight: 0.95 },
      { candidates: ["困る", "上", "困り"], weight: 0.45 },
      { candidates: ["にこり", "微笑み", "口角上げ"], weight: 0.35 },
    ],
  },
  {
    id: "surprised",
    label: "Surprised",
    channels: [
      { candidates: ["びっくり", "驚き", "見開き", "Surprised"], weight: 0.95 },
      { candidates: ["お", "あ", "口開け"], weight: 0.45 },
    ],
  },
  {
    id: "wink",
    label: "Wink",
    channels: [
      { candidates: ["ウィンク", "ウインク", "ウィンク２", "Wink"], weight: 1.0 },
      { candidates: ["にこり", "笑い", "口角上げ"], weight: 0.45 },
    ],
  },
  {
    id: "angry",
    label: "Angry",
    channels: [
      { candidates: ["怒り", "むっ", "Angry"], weight: 0.9 },
      { candidates: ["真面目", "睨み", "ジト目"], weight: 0.4 },
    ],
  },
  {
    id: "sad",
    label: "Sad",
    channels: [
      { candidates: ["悲しい", "Sad"], weight: 0.85 },
      { candidates: ["困る", "困り", "下"], weight: 0.6 },
      { candidates: ["涙"], weight: 0.5 },
    ],
  },
];

export function resolvePresetMorphWeights(
  presetId: ExpressionPresetId,
  availableMorphs: readonly string[]
): Record<string, number> {
  const result: Record<string, number> = {};
  const preset = EXPRESSION_PRESETS.find((p) => p.id === presetId);
  if (!preset) return result;

  const morphSet = new Set(availableMorphs);
  for (const channel of preset.channels) {
    for (const candidate of channel.candidates) {
      if (morphSet.has(candidate)) {
        result[candidate] = channel.weight;
        break;
      }
    }
  }
  return result;
}
