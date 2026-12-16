import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";

import type { WuWaSharedUniformState } from "./wuwaToonPlugin";

export type GltfMaterialCategory = "face" | "hair" | "eye" | "skin" | "cloth";

export function classifyGltfMaterialCategory(
  materialName: string
): GltfMaterialCategory {
  const lower = materialName.toLowerCase();
  if (
    /(?:eye|iris)/i.test(lower) &&
    !/(?:eyebrow|eyelash|brow|lash|shadow)/i.test(lower)
  ) {
    return "eye";
  }
  if (/(?:face|head|brow|lash|mouth|lip|tongue|teeth)/i.test(lower)) {
    return "face";
  }
  if (/(?:hair|bangs)/i.test(lower)) {
    return "hair";
  }
  if (/(?:body|skin|arm|leg|hand|foot)/i.test(lower)) {
    return "skin";
  }
  return "cloth";
}

class GltfToonMaterialDefines extends MaterialDefines {
  public WUWA_GLTF_TOON = false;
  public WUWA_GLTF_CAT_HAIR = false;
  public WUWA_GLTF_CAT_FACE = false;
  public WUWA_GLTF_CAT_EYE = false;
  public WUWA_GLTF_CAT_SKIN = false;
}

/**
 * MaterialPluginBase for Babylon PBRMaterial that brings the WuWa cel/toon
 * shading pipeline (cel shadow ramp, warm/cool shadow tint, back-fill,
 * hair specular sheen, and Fresnel rim lighting) to Mongil & AKE glTF/GLB models.
 *
 * Driven by the same WuWaSharedUniformState used by WuWaToonMaterialPlugin,
 * so all Shader tab sliders and lighting presets control glTF and MMD characters identically.
 */
export class GltfToonMaterialPlugin extends MaterialPluginBase {
  private readonly _shared: WuWaSharedUniformState;
  private readonly _category: GltfMaterialCategory;
  private _isEnabled: boolean;

  public constructor(
    material: PBRMaterial,
    category: GltfMaterialCategory,
    sharedState: WuWaSharedUniformState,
    enabled = true
  ) {
    super(
      material,
      "GltfToonMaterialPlugin",
      220,
      new GltfToonMaterialDefines(),
      true,
      true
    );
    this.doNotSerialize = true;
    this._shared = sharedState;
    this._category = category;
    this._isEnabled = enabled;
    this._enable(enabled);
    if (enabled) {
      this.markAllDefinesAsDirty();
    }
  }

  public get isEnabled(): boolean {
    return this._isEnabled;
  }

  public set isEnabled(value: boolean) {
    if (this._isEnabled === value) return;
    this._isEnabled = value;
    this._enable(value);
    this.markAllDefinesAsDirty();
  }

  public override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL;
  }

  public override getClassName(): string {
    return "GltfToonMaterialPlugin";
  }

  public override prepareDefines(
    defines: GltfToonMaterialDefines,
    _scene: Scene,
    _mesh: AbstractMesh
  ): void {
    if (!this._isEnabled) {
      defines.WUWA_GLTF_TOON = false;
      defines.WUWA_GLTF_CAT_HAIR = false;
      defines.WUWA_GLTF_CAT_FACE = false;
      defines.WUWA_GLTF_CAT_EYE = false;
      defines.WUWA_GLTF_CAT_SKIN = false;
      return;
    }

    defines.WUWA_GLTF_TOON = true;
    defines.WUWA_GLTF_CAT_HAIR = this._category === "hair";
    defines.WUWA_GLTF_CAT_FACE = this._category === "face";
    defines.WUWA_GLTF_CAT_EYE = this._category === "eye";
    defines.WUWA_GLTF_CAT_SKIN = this._category === "skin";
  }

  public override getUniforms(): {
    ubo?: Array<{ name: string; size: number; type: string }>;
    fragment?: string;
  } {
    return {
      ubo: [
        { name: "wuwaLightDir", size: 3, type: "vec3" },
        { name: "wuwaToonParams", size: 4, type: "vec4" },
        { name: "wuwaShadowTint", size: 4, type: "vec4" },
        { name: "wuwaHeadForward", size: 3, type: "vec3" },
        { name: "wuwaHeadRight", size: 3, type: "vec3" },
        { name: "wuwaHeadUp", size: 3, type: "vec3" },
        { name: "wuwaHeadCenter", size: 4, type: "vec4" },
        { name: "wuwaFaceParams", size: 4, type: "vec4" },
      ],
      fragment: `
#ifdef WUWA_GLTF_TOON
uniform vec3 wuwaLightDir;
uniform vec4 wuwaToonParams;
uniform vec4 wuwaShadowTint;
uniform vec3 wuwaHeadForward;
uniform vec3 wuwaHeadRight;
uniform vec3 wuwaHeadUp;
uniform vec4 wuwaHeadCenter;
uniform vec4 wuwaFaceParams;
#endif
`,
    };
  }

  public override isReadyForSubMesh(
    _defines: GltfToonMaterialDefines,
    _scene: Scene
  ): boolean {
    return true;
  }

  public override bindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: unknown,
    _subMesh: SubMesh
  ): void {
    if (!this._isEnabled) return;

    uniformBuffer.updateVector3("wuwaLightDir", this._shared.lightDir);
    uniformBuffer.updateVector4("wuwaToonParams", this._shared.toonParams);
    uniformBuffer.updateVector4("wuwaShadowTint", this._shared.shadowTint);
    uniformBuffer.updateVector3("wuwaHeadForward", this._shared.headForward);
    uniformBuffer.updateVector3("wuwaHeadRight", this._shared.headRight);
    uniformBuffer.updateVector3("wuwaHeadUp", this._shared.headUp);
    uniformBuffer.updateVector4("wuwaHeadCenter", this._shared.headCenterAndRadius);
    uniformBuffer.updateVector4("wuwaFaceParams", this._shared.faceParams);
  }

  public override getCustomCode(
    shaderType: string
  ): Record<string, string> | null {
    if (shaderType !== "fragment") return null;

    return {
      CUSTOM_FRAGMENT_BEFORE_FOG: /* glsl */ `
#if defined(WUWA_GLTF_TOON) && defined(NORMAL)
{
  vec3 albedo = max(surfaceAlbedo, vec3(0.0));
  vec3 nW = normalize(normalW);
  vec3 L = normalize(wuwaLightDir);
  vec3 V = normalize(vEyePosition.xyz - vPositionW);

  float shadowSoftness = max(0.02, wuwaToonParams.x);
  float rimIntensity = wuwaToonParams.y;
  float hairSpecIntensity = wuwaToonParams.z;
  float backFillIntensity = wuwaShadowTint.w;

  // Convert sRGB uniform tints into linear space for PBRMaterial's linear pipeline.
  vec3 shadowTintLin = pow(max(wuwaShadowTint.rgb, vec3(0.0)), vec3(2.2));
  vec3 rimColorLin = pow(max(wuwaFaceParams.yzw, vec3(0.0)), vec3(2.2));

  float ndotl = dot(nW, L);

  // Soften facial normals slightly toward a gentle anime face curve so nose/cheek polygons
  // do not form harsh triangles under side/top lights.
  #ifdef WUWA_GLTF_CAT_FACE
    float faceHeadDot = dot(normalize(wuwaHeadForward), L);
    float faceNdotL = mix(ndotl, faceHeadDot * 0.72 + 0.28, 0.55);
    float rampCenter = 0.04;
    float rampWidth = max(0.06, shadowSoftness * 1.45);
    float litFactor = smoothstep(rampCenter - rampWidth, rampCenter + rampWidth, faceNdotL);
  #elif defined(WUWA_GLTF_CAT_EYE)
    float litFactor = mix(0.86, 1.0, smoothstep(-0.35, 0.45, ndotl));
  #else
    float rampCenter = 0.08;
    float rampWidth = shadowSoftness;
    float litFactor = smoothstep(rampCenter - rampWidth, rampCenter + rampWidth, ndotl);
  #endif

  // Warm skin shadow tint vs. cool/tinted shadow for hair and outfits.
  vec3 baseShadowTint = shadowTintLin * mix(0.62, 0.78, backFillIntensity * 0.45);
  #if defined(WUWA_GLTF_CAT_SKIN) || defined(WUWA_GLTF_CAT_FACE)
    vec3 warmSkinTint = pow(vec3(0.92, 0.72, 0.68), vec3(2.2));
    baseShadowTint = mix(baseShadowTint, warmSkinTint, 0.42);
  #endif

  vec3 shadowColor = albedo * baseShadowTint;
  vec3 litColor = albedo * 1.04;
  vec3 toonColor = mix(shadowColor, litColor, litFactor);

  // Subtle back-fill light so shadowed silhouettes keep readable detail.
  float backLight = smoothstep(-0.4, 0.9, dot(nW, -L));
  toonColor += albedo * backLight * (1.0 - litFactor) * backFillIntensity * 0.14;

  // Stylized anime hair specular band.
  #ifdef WUWA_GLTF_CAT_HAIR
    vec3 H = normalize(L + V);
    float ndoth = max(dot(nW, H), 0.0);
    float aniso = pow(clamp(1.0 - abs(ndoth - 0.86) * 4.5, 0.0, 1.0), 3.0);
    float hairLit = smoothstep(-0.1, 0.4, ndotl);
    toonColor += (albedo * 0.75 + vec3(0.25)) * aniso * hairLit * hairSpecIntensity * 0.34;
  #endif

  // Subtle cel specular accent on shiny cloth/metal parts.
  #if !defined(WUWA_GLTF_CAT_FACE) && !defined(WUWA_GLTF_CAT_EYE) && !defined(WUWA_GLTF_CAT_SKIN) && !defined(WUWA_GLTF_CAT_HAIR)
    vec3 H = normalize(L + V);
    float spec = smoothstep(0.90, 0.96, max(dot(nW, H), 0.0)) * litFactor;
    toonColor += (albedo * 0.5 + vec3(0.35)) * spec * 0.14;
  #endif

  // Fresnel rim light matching WuWaToonMaterialPlugin.
  float fresnel = pow(1.0 - max(dot(nW, V), 0.0), 4.0);
  float rimDirMask = smoothstep(-0.45, 0.6, dot(nW, L) * 0.5 + 0.5);
  float rimScale = rimIntensity;
  #ifdef WUWA_GLTF_CAT_FACE
    rimScale *= 0.55;
  #elif defined(WUWA_GLTF_CAT_EYE)
    rimScale = 0.0;
  #endif
  vec3 rimTint = mix(rimColorLin, albedo + vec3(0.18), 0.32);
  toonColor += rimTint * fresnel * rimDirMask * rimScale * 0.38;

  // Preserve emissive glow (e.g. glowing eyes/accents).
  #ifdef EMISSIVE
    toonColor += finalEmissive;
  #endif

  finalColor.rgb = max(toonColor, vec3(0.0));
}
#endif
`,
    };
  }
}
