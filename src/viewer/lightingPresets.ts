import type { BackdropMode } from "./types";
import type { WuWaShaderSettings } from "./wuwaToonPlugin";

export type LightingPresetId =
  | "daylight"
  | "studioSoft"
  | "nightNeon"
  | "transparentOverlay";

export interface LightingPreset {
  id: LightingPresetId;
  label: string;
  description: string;
  recommendedBackdrop?: BackdropMode;
  settings: Omit<WuWaShaderSettings, "mode" | "outlineWidth" | "normalStrength">;
}

export const LIGHTING_PRESETS: readonly LightingPreset[] = [
  {
    id: "daylight",
    label: "Daylight",
    description: "Crisp outdoor sun with warm-neutral anime shadows",
    settings: {
      lightAzimuthDeg: 32,
      lightElevationDeg: 38,
      shadowSoftness: 0.08,
      shadowWarmth: 0.52,
      backFillIntensity: 0.48,
      rimIntensity: 0.46,
      rimColor: [1.0, 0.97, 0.92],
      hairSpecIntensity: 0.72,
      faceSdfStrength: 0.88,
      eyeThroughHairAlpha: 0.38,
      bloomIntensity: 0.16,
      exposure: 1.04,
      contrast: 1.04,
      toneMappingEnabled: true,
      fxaaEnabled: true,
      contactShadowAlpha: 0.34,
    },
  },
  {
    id: "studioSoft",
    label: "Studio Soft",
    description: "Soft portrait key light with luminous wrap & gentle bloom",
    settings: {
      lightAzimuthDeg: 22,
      lightElevationDeg: 26,
      shadowSoftness: 0.13,
      shadowWarmth: 0.6,
      backFillIntensity: 0.68,
      rimIntensity: 0.42,
      rimColor: [0.96, 0.98, 1.0],
      hairSpecIntensity: 0.62,
      faceSdfStrength: 0.92,
      eyeThroughHairAlpha: 0.42,
      bloomIntensity: 0.2,
      exposure: 1.07,
      contrast: 1.02,
      toneMappingEnabled: true,
      fxaaEnabled: true,
      contactShadowAlpha: 0.3,
    },
  },
  {
    id: "nightNeon",
    label: "Night Neon",
    description: "Dramatic cool shadows with electric cyan Fresnel rim & glow",
    settings: {
      lightAzimuthDeg: -122,
      lightElevationDeg: 20,
      shadowSoftness: 0.07,
      shadowWarmth: 0.12,
      backFillIntensity: 0.55,
      rimIntensity: 1.15,
      rimColor: [0.42, 0.86, 1.0],
      hairSpecIntensity: 0.85,
      faceSdfStrength: 0.84,
      eyeThroughHairAlpha: 0.46,
      bloomIntensity: 0.34,
      exposure: 0.98,
      contrast: 1.12,
      toneMappingEnabled: true,
      fxaaEnabled: true,
      contactShadowAlpha: 0.42,
    },
  },
  {
    id: "transparentOverlay",
    label: "Overlay",
    description: "Clean front-lit desktop companion preset with soft foot grounding",
    recommendedBackdrop: "transparent",
    settings: {
      lightAzimuthDeg: 24,
      lightElevationDeg: 30,
      shadowSoftness: 0.11,
      shadowWarmth: 0.5,
      backFillIntensity: 0.72,
      rimIntensity: 0.52,
      rimColor: [0.95, 0.98, 1.0],
      hairSpecIntensity: 0.64,
      faceSdfStrength: 0.9,
      eyeThroughHairAlpha: 0.4,
      bloomIntensity: 0.1,
      exposure: 1.05,
      contrast: 1.03,
      toneMappingEnabled: true,
      fxaaEnabled: true,
      contactShadowAlpha: 0.38,
    },
  },
];

export function getLightingPreset(id: LightingPresetId): LightingPreset {
  return (
    LIGHTING_PRESETS.find((preset) => preset.id === id) ?? LIGHTING_PRESETS[0]
  );
}
