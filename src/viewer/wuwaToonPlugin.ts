import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { MmdStandardMaterial } from "babylon-mmd/esm/Loader/mmdStandardMaterial";

import type { DiscoveredAuxMaps, WuWaMaterialCategory } from "./wuwaAuxDiscovery";

export type ShaderMode = "toon" | "raw";

export interface WuWaShaderSettings {
  mode: ShaderMode;
  lightAzimuthDeg: number;
  lightElevationDeg: number;
  shadowSoftness: number;
  shadowWarmth: number;
  backFillIntensity: number;
  rimIntensity: number;
  rimColor: [number, number, number];
  hairSpecIntensity: number;
  normalStrength: number;
  outlineWidth: number;
  faceSdfStrength: number;
  eyeThroughHairAlpha: number;
  bloomIntensity: number;
  exposure: number;
  contrast: number;
  toneMappingEnabled: boolean;
  fxaaEnabled: boolean;
  contactShadowAlpha: number;
}

export const DEFAULT_WUWA_SHADER_SETTINGS: WuWaShaderSettings = {
  mode: "toon",
  lightAzimuthDeg: 32,
  lightElevationDeg: 34,
  shadowSoftness: 0.09,
  shadowWarmth: 0.45,
  backFillIntensity: 0.48,
  rimIntensity: 0.48,
  rimColor: [0.94, 0.97, 1.0],
  hairSpecIntensity: 0.65,
  normalStrength: 0.55,
  outlineWidth: 1.0,
  faceSdfStrength: 0.88,
  eyeThroughHairAlpha: 0.38,
  bloomIntensity: 0.16,
  exposure: 1.04,
  contrast: 1.04,
  toneMappingEnabled: true,
  fxaaEnabled: true,
  contactShadowAlpha: 0.34,
};

export interface WuWaSharedUniformState {
  lightDir: Vector3;
  toonParams: Vector4;
  shadowTint: Vector4;
  headForward: Vector3;
  headRight: Vector3;
  headUp: Vector3;
  headCenterAndRadius: Vector4;
  faceParams: Vector4;
}

export function computeLightDirectionFromAngles(
  azimuthDeg: number,
  elevationDeg: number,
  target = new Vector3()
): Vector3 {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  // Point from surface toward light; negative Z is toward the default front camera.
  target.set(
    Math.sin(az) * cosEl,
    Math.sin(el),
    -Math.cos(az) * cosEl
  );
  return target.normalize();
}

export function createSharedUniformState(
  settings: WuWaShaderSettings
): WuWaSharedUniformState {
  const state: WuWaSharedUniformState = {
    lightDir: new Vector3(),
    toonParams: new Vector4(),
    shadowTint: new Vector4(),
    headForward: new Vector3(0, 0, -1),
    headRight: new Vector3(-1, 0, 0),
    headUp: new Vector3(0, 1, 0),
    headCenterAndRadius: new Vector4(0, 15.5, 0, 1.2),
    faceParams: new Vector4(),
  };
  updateSharedUniformState(state, settings);
  return state;
}

export function updateSharedUniformState(
  state: WuWaSharedUniformState,
  settings: WuWaShaderSettings
): void {
  computeLightDirectionFromAngles(
    settings.lightAzimuthDeg,
    settings.lightElevationDeg,
    state.lightDir
  );
  state.toonParams.set(
    settings.shadowSoftness,
    settings.rimIntensity,
    settings.hairSpecIntensity,
    settings.normalStrength
  );
  // sRGB-calibrated luminous anime shadow tints (avoid muddy dark shadows).
  const coolR = 0.75;
  const coolG = 0.78;
  const coolB = 0.90;
  const warmR = 0.89;
  const warmG = 0.79;
  const warmB = 0.78;
  const w = Math.max(0, Math.min(1, settings.shadowWarmth));
  state.shadowTint.set(
    coolR + (warmR - coolR) * w,
    coolG + (warmG - coolG) * w,
    coolB + (warmB - coolB) * w,
    Math.max(0, Math.min(1.5, settings.backFillIntensity))
  );
  state.faceParams.set(
    Math.max(0, Math.min(1, settings.faceSdfStrength)),
    settings.rimColor[0],
    settings.rimColor[1],
    settings.rimColor[2]
  );
}

class WuWaToonMaterialDefines extends MaterialDefines {
  public WUWA_TOON = false;
  public WUWA_NORMAL_MAP = false;
  public WUWA_ID_MAP = false;
  public WUWA_HAIR_MASK = false;
  public WUWA_LIGHT_DETAIL = false;
  public WUWA_SKIN_LUT = false;
  public WUWA_HET_MAP = false;
  public WUWA_CAT_HAIR = false;
  public WUWA_CAT_FACE = false;
  public WUWA_CAT_EYE = false;
  public WUWA_CAT_SKIN = false;
  public WUWA_MOUTH_IN = false;
}

/**
 * Clean-room WuWa anime cel-shading MaterialPluginBase for MmdStandardMaterial.
 * Priority 200 ensures it runs after babylon-mmd's MmdPluginMaterial (priority 100)
 * while preserving SDEF skinning, morph targets, alpha testing, and outlines.
 */
export class WuWaToonMaterialPlugin extends MaterialPluginBase {
  private readonly _shared: WuWaSharedUniformState;
  private readonly _category: WuWaMaterialCategory;
  private readonly _isMouthInterior: boolean;
  private _normalTex: Texture | null;
  private _idTex: Texture | null;
  private _hairMaskTex: Texture | null;
  private _lightDetailTex: Texture | null;
  private _skinLutTex: Texture | null;
  private _hetTex: Texture | null;
  private _loadObservers: Array<{ tex: Texture; obs: Observer<Texture> }> = [];
  private _isEnabled: boolean;
  private _disposed = false;

  public constructor(
    material: MmdStandardMaterial,
    auxMaps: DiscoveredAuxMaps,
    sharedState: WuWaSharedUniformState,
    enabled: boolean
  ) {
    super(
      material,
      "WuWaToon",
      200,
      new WuWaToonMaterialDefines(),
      true,
      false
    );
    this.doNotSerialize = true;
    this._shared = sharedState;
    this._category = auxMaps.category;
    this._isMouthInterior = auxMaps.isMouthInterior;
    this._normalTex = auxMaps.normal;
    this._idTex = auxMaps.id;
    this._hairMaskTex = auxMaps.hairMask;
    this._lightDetailTex = auxMaps.lightDetail;
    this._skinLutTex = auxMaps.skinLut;
    this._hetTex = auxMaps.het;
    this._isEnabled = enabled;

    this._watchTextureReadiness(this._normalTex);
    this._watchTextureReadiness(this._idTex);
    this._watchTextureReadiness(this._hairMaskTex);
    this._watchTextureReadiness(this._lightDetailTex);
    this._watchTextureReadiness(this._skinLutTex);
    this._watchTextureReadiness(this._hetTex);

    this._enable(enabled);
    if (enabled) {
      this.markAllDefinesAsDirty();
    }
  }

  private _watchTextureReadiness(tex: Texture | null): void {
    if (!tex || tex.isReady()) return;
    const obs = tex.onLoadObservable.addOnce(() => {
      if (!this._disposed && this._isEnabled) {
        this.markAllDefinesAsDirty();
      }
    });
    if (obs) {
      this._loadObservers.push({ tex, obs });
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
    return "WuWaToonMaterialPlugin";
  }

  public override prepareDefines(
    defines: WuWaToonMaterialDefines,
    scene: Scene,
    _mesh: AbstractMesh
  ): void {
    if (!this._isEnabled) {
      defines.WUWA_TOON = false;
      defines.WUWA_NORMAL_MAP = false;
      defines.WUWA_ID_MAP = false;
      defines.WUWA_HAIR_MASK = false;
      defines.WUWA_LIGHT_DETAIL = false;
      defines.WUWA_SKIN_LUT = false;
      defines.WUWA_HET_MAP = false;
      defines.WUWA_CAT_HAIR = false;
      defines.WUWA_CAT_FACE = false;
      defines.WUWA_CAT_EYE = false;
      defines.WUWA_CAT_SKIN = false;
      defines.WUWA_MOUTH_IN = false;
      return;
    }

    const texturesEnabled = scene.texturesEnabled;
    defines.WUWA_TOON = true;
    defines.WUWA_NORMAL_MAP =
      texturesEnabled && this._normalTex !== null && this._normalTex.isReady();
    defines.WUWA_ID_MAP =
      texturesEnabled && this._idTex !== null && this._idTex.isReady();
    defines.WUWA_HAIR_MASK =
      texturesEnabled && this._hairMaskTex !== null && this._hairMaskTex.isReady();
    defines.WUWA_LIGHT_DETAIL =
      texturesEnabled && this._lightDetailTex !== null && this._lightDetailTex.isReady();
    defines.WUWA_SKIN_LUT =
      texturesEnabled && this._skinLutTex !== null && this._skinLutTex.isReady();
    defines.WUWA_HET_MAP =
      texturesEnabled && this._hetTex !== null && this._hetTex.isReady();
    defines.WUWA_CAT_HAIR = this._category === "hair";
    defines.WUWA_CAT_FACE = this._category === "face";
    defines.WUWA_CAT_EYE = this._category === "eye";
    defines.WUWA_CAT_SKIN = this._category === "skin";
    defines.WUWA_MOUTH_IN = this._isMouthInterior;
  }

  public override getSamplers(samplers: string[]): void {
    samplers.push(
      "wuwaNormalSampler",
      "wuwaIdSampler",
      "wuwaHairMaskSampler",
      "wuwaLightDetailSampler",
      "wuwaSkinLutSampler",
      "wuwaHetSampler"
    );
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
#ifdef WUWA_TOON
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
    _defines: WuWaToonMaterialDefines,
    _scene: Scene
  ): boolean {
    // Never block submesh rendering on optional aux maps; they activate seamlessly once loaded.
    return true;
  }

  public override bindForSubMesh(
    uniformBuffer: UniformBuffer,
    scene: Scene,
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

    if (scene.texturesEnabled) {
      if (this._normalTex && this._normalTex.isReady()) {
        uniformBuffer.setTexture("wuwaNormalSampler", this._normalTex);
      }
      if (this._idTex && this._idTex.isReady()) {
        uniformBuffer.setTexture("wuwaIdSampler", this._idTex);
      }
      if (this._hairMaskTex && this._hairMaskTex.isReady()) {
        uniformBuffer.setTexture("wuwaHairMaskSampler", this._hairMaskTex);
      }
      if (this._lightDetailTex && this._lightDetailTex.isReady()) {
        uniformBuffer.setTexture("wuwaLightDetailSampler", this._lightDetailTex);
      }
      if (this._skinLutTex && this._skinLutTex.isReady()) {
        uniformBuffer.setTexture("wuwaSkinLutSampler", this._skinLutTex);
      }
      if (this._hetTex && this._hetTex.isReady()) {
        uniformBuffer.setTexture("wuwaHetSampler", this._hetTex);
      }
    }
  }

  public override hasTexture(texture: Texture): boolean {
    return (
      this._normalTex === texture ||
      this._idTex === texture ||
      this._hairMaskTex === texture ||
      this._lightDetailTex === texture ||
      this._skinLutTex === texture ||
      this._hetTex === texture
    );
  }

  public override getActiveTextures(activeTextures: Texture[]): void {
    if (this._normalTex) activeTextures.push(this._normalTex);
    if (this._idTex) activeTextures.push(this._idTex);
    if (this._hairMaskTex) activeTextures.push(this._hairMaskTex);
    if (this._lightDetailTex) activeTextures.push(this._lightDetailTex);
    if (this._skinLutTex) activeTextures.push(this._skinLutTex);
    if (this._hetTex) activeTextures.push(this._hetTex);
  }

  public override getCustomCode(
    shaderType: string
  ): Record<string, string> | null {
    if (shaderType !== "fragment") return null;

    return {
      CUSTOM_FRAGMENT_DEFINITIONS: /* glsl */ `
#ifdef WUWA_TOON
#ifdef WUWA_NORMAL_MAP
uniform sampler2D wuwaNormalSampler;
#endif
#ifdef WUWA_ID_MAP
uniform sampler2D wuwaIdSampler;
#endif
#ifdef WUWA_HAIR_MASK
uniform sampler2D wuwaHairMaskSampler;
#endif
#ifdef WUWA_LIGHT_DETAIL
uniform sampler2D wuwaLightDetailSampler;
#endif
#ifdef WUWA_SKIN_LUT
uniform sampler2D wuwaSkinLutSampler;
#endif
#ifdef WUWA_HET_MAP
uniform sampler2D wuwaHetSampler;
#endif

vec3 wuwaPerturbNormal(vec3 nW, vec3 posW, vec2 uv, vec3 nSample, float strength) {
  vec3 dp1 = dFdx(posW);
  vec3 dp2 = dFdy(posW);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, nW);
  vec3 dp1perp = cross(nW, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invMax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-8);
  mat3 tbn = mat3(T * invMax, B * invMax, nW);
  vec3 tn;
  // UE4 / DirectX normal maps invert green (Y) relative to OpenGL tangent space.
  tn.x = (nSample.x * 2.0 - 1.0) * strength;
  tn.y = -(nSample.y * 2.0 - 1.0) * strength;
  tn.z = sqrt(max(0.0, 1.0 - dot(tn.xy, tn.xy)));
  return normalize(tbn * tn);
}
#endif
`,
      CUSTOM_FRAGMENT_BEFORE_FOG: /* glsl */ `
#if defined(WUWA_TOON) && defined(NORMAL)
{
  #ifdef DIFFUSE
    vec2 wuwaUV = vDiffuseUV + uvOffset;
  #else
    vec2 wuwaUV = vec2(0.0);
  #endif

  vec3 N = normalize(vNormalW);
  if (!gl_FrontFacing) {
    N = -N;
  }
  vec3 V = normalize(viewDirectionW);
  vec3 L = normalize(wuwaLightDir);

  float metallic = 0.0;
  #if defined(WUWA_NORMAL_MAP) && defined(DIFFUSE)
    float nStrength = wuwaToonParams.w;
    #if defined(WUWA_CAT_FACE) || defined(WUWA_CAT_EYE)
      nStrength *= 0.2;
    #endif
    vec3 nSample = texture2D(wuwaNormalSampler, wuwaUV).xyz;
    N = wuwaPerturbNormal(N, vPositionW, wuwaUV, nSample, nStrength);
    // In WuWa UE4 normal maps, blue channel packs metallic/specular mask.
    metallic = smoothstep(0.32, 0.78, nSample.b);
  #endif

  #if defined(WUWA_ID_MAP) && defined(DIFFUSE)
    vec4 idSample = texture2D(wuwaIdSampler, wuwaUV);
    metallic = max(metallic, smoothstep(0.55, 0.90, idSample.r) * 0.45);
  #endif

  float ndotl = dot(N, L);
  float halfLambert = ndotl * 0.5 + 0.5;

  float softness = max(0.008, wuwaToonParams.x);
  #if defined(WUWA_CAT_FACE) || defined(WUWA_CAT_EYE)
    softness *= 2.0;
  #endif

  float band1 = smoothstep(0.46 - softness, 0.46 + softness, halfLambert);
  float band2 = smoothstep(0.72 - softness * 1.4, 0.72 + softness * 1.4, halfLambert);
  float celRamp = mix(0.0, mix(0.88, 1.0, band2), band1);

  // M4: Head-bone-aligned Face SDF shadow shading + spherical normal smoothing.
  // Eliminates harsh nose/eye-socket polygon shadows at all 360-deg light angles.
  #if defined(WUWA_CAT_FACE) && !defined(WUWA_MOUTH_IN)
    float hetExclude = 0.0;
    #if defined(WUWA_HET_MAP) && defined(DIFFUSE)
      // WuWa Face_HET masks mouth cavity / excluded areas as white (1.0) and skin as black (0.0).
      hetExclude = smoothstep(0.35, 0.65, texture2D(wuwaHetSampler, wuwaUV).r);
    #endif
    float faceSdfWeight = wuwaFaceParams.x * (1.0 - hetExclude);
    if (faceSdfWeight > 0.001) {
      vec3 headFwd = normalize(wuwaHeadForward);
      vec3 headRight = normalize(wuwaHeadRight);
      vec3 headUp = normalize(wuwaHeadUp);

      // Blend surface normal toward a smooth head-centered sphere for clean rim/hemi response.
      vec3 toFrag = vPositionW - wuwaHeadCenter.xyz;
      float headRadius = max(0.08, wuwaHeadCenter.w);
      vec3 nSphere = normalize(toFrag + headFwd * (headRadius * 0.28));
      N = normalize(mix(N, nSphere, faceSdfWeight * 0.82));
      ndotl = dot(N, L);
      halfLambert = ndotl * 0.5 + 0.5;

      // Project fragment and light into head-bone local coordinates.
      vec3 pLocal = toFrag / headRadius;
      float px = dot(pLocal, headRight);
      float py = dot(pLocal, headUp);
      float pz = dot(pLocal, headFwd);

      float lf = dot(L, headFwd);
      float lr = dot(L, headRight);
      float lu = dot(L, headUp);
      float horizLen = length(vec2(lr, lf)) + 1e-4;
      float lfNorm = lf / horizLen;
      float lrNorm = lr / horizLen;

      // Continuous signed cheek/nose-bridge SDF: zero popping when light crosses 0 or 180 deg.
      float cheekContour = px * lrNorm * 0.64 + pz * 0.24 - abs(py - 0.06) * 0.10;
      float lightSweep = lfNorm * 0.68 + clamp(lu, -0.35, 0.55) * 0.16 + 0.14;
      float sdfEdge = max(0.04, softness * 1.45);
      float faceSdfBand = smoothstep(-sdfEdge, sdfEdge, cheekContour + lightSweep);

      band1 = mix(band1, faceSdfBand, faceSdfWeight);
      celRamp = mix(celRamp, mix(0.0, 1.0, faceSdfBand), faceSdfWeight);
    }
  #endif

  #ifdef WUWA_CAT_EYE
    // Keep irises crisp and luminous even when facing away from the key light.
    celRamp = mix(0.72, 1.0, celRamp);
  #endif

  vec3 albedo = baseColor.rgb * diffuseColor;
  vec3 shadowColor = wuwaShadowTint.rgb;
  #if defined(WUWA_CAT_FACE) || defined(WUWA_CAT_SKIN)
    shadowColor = mix(shadowColor, vec3(0.92, 0.82, 0.80), 0.45);
  #endif

  vec3 shadowAlbedo = albedo * shadowColor;
  #if defined(WUWA_LIGHT_DETAIL) && defined(DIFFUSE)
    // WuWa _LD maps store Kuro's hand-painted shadow-side diffuse color.
    vec3 ldAlbedo = texture2D(wuwaLightDetailSampler, wuwaUV).rgb * diffuseColor;
    vec3 safeLd = max(ldAlbedo, shadowAlbedo * 0.78);
    shadowAlbedo = mix(shadowAlbedo, safeLd, 0.50);
  #endif

  // Hemisphere sky/ground bounce + soft back-fill light so backs never look muddy or pitch dark.
  float backFillStrength = wuwaShadowTint.w;
  vec3 Lback = normalize(vec3(-L.x, max(0.35, L.y + 0.35), -L.z));
  float backNdotL = max(dot(N, Lback), 0.0);
  float hemiBounce = mix(0.94, 1.05, N.y * 0.5 + 0.5);

  vec3 litAlbedo = albedo * 1.04;
  vec3 backLitShadow = mix(shadowAlbedo, litAlbedo, backNdotL * backFillStrength * 0.48);
  vec3 toonColor = mix(backLitShadow, litAlbedo, celRamp) * hemiBounce;

  // Warm SSS terminator band on skin/face from row 0 of _Skin LUT (v=0.98 with invertY=true).
  #if defined(WUWA_SKIN_LUT) && (defined(WUWA_CAT_SKIN) || defined(WUWA_CAT_FACE))
    float terminator = band1 * (1.0 - band1) * 4.0;
    vec3 sssTint = texture2D(wuwaSkinLutSampler, vec2(clamp(halfLambert, 0.05, 0.95), 0.98)).rgb;
    toonColor += albedo * sssTint * terminator * 0.14;
  #endif

  // Hair angel-ring highlight driven by _HM (R = primary mask, G = secondary, B = strand attenuation)
  #ifdef WUWA_CAT_HAIR
    vec3 H = normalize(L + V);
    float ndoth = max(dot(N, H), 0.0);
    float hairSheen = smoothstep(0.60, 0.88, ndoth);
    float hmMask = 0.65;
    float hmStrand = 1.0;
    #if defined(WUWA_HAIR_MASK) && defined(DIFFUSE)
      vec4 hmSample = texture2D(wuwaHairMaskSampler, wuwaUV);
      hmMask = clamp(hmSample.r * 1.15 + hmSample.g * 0.55, 0.0, 1.0);
      hmStrand = mix(0.75, 1.0, hmSample.b);
    #endif
    float hairBand = (hairSheen * 0.65 + 0.35) * hmMask * mix(0.25, 1.0, band1);
    vec3 hairSpecTint = mix(vec3(1.0), albedo * 1.35 + vec3(0.22), 0.45);
    toonColor = toonColor * hmStrand + hairSpecTint * hairBand * wuwaToonParams.z * 0.42;
  #endif

  // Metallic / glossy accent specular driven by _N.b + _ID
  #if !defined(WUWA_CAT_HAIR) && !defined(WUWA_CAT_EYE) && !defined(WUWA_CAT_FACE)
    if (metallic > 0.04) {
      vec3 H = normalize(L + V);
      float ndoth = max(dot(N, H), 0.0);
      float specStep = smoothstep(0.45, 0.68, pow(ndoth, 36.0));
      vec3 specTint = mix(vec3(1.0), albedo * 1.3 + vec3(0.15), 0.5);
      toonColor += specTint * specStep * metallic * mix(0.25, 1.0, band1) * 0.65;
    }
  #endif

  // Subtle anime iris catchlight glint from WuWa Eye_HET concentric highlight mask.
  #if defined(WUWA_CAT_EYE) && defined(WUWA_HET_MAP) && defined(DIFFUSE)
    float eyeHet = texture2D(wuwaHetSampler, wuwaUV).r;
    float eyeView = clamp(dot(N, V), 0.0, 1.0);
    toonColor += vec3(0.95, 0.98, 1.0) * eyeHet * (0.06 + 0.12 * eyeView);
  #endif

  // Crisp Fresnel rim light (works from both front and back angles)
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float rimRaw = pow(1.0 - ndotv, 3.0);
  float rimGate = 0.45 + 0.55 * clamp(ndotl * 0.5 + 0.5, 0.0, 1.0);
  float rimFactor = smoothstep(0.34, 0.62, rimRaw) * rimGate;
  float rimScale = wuwaToonParams.y;
  #ifdef WUWA_CAT_EYE
    rimScale *= 0.15;
  #endif
  #ifdef WUWA_CAT_FACE
    rimScale *= 0.72;
  #endif
  vec3 rimTint = mix(wuwaFaceParams.yzw, albedo + vec3(0.32), 0.32);
  toonColor += rimTint * rimFactor * rimScale * 0.48;

  color.rgb = clamp(toonColor, 0.0, 1.0);
}
#endif
`,
    };
  }

  public override dispose(forceDisposeTextures?: boolean): void {
    this._disposed = true;
    for (const { tex, obs } of this._loadObservers) {
      tex.onLoadObservable.remove(obs);
    }
    this._loadObservers = [];

    if (forceDisposeTextures) {
      this._normalTex?.dispose();
      this._idTex?.dispose();
      this._hairMaskTex?.dispose();
      this._lightDetailTex?.dispose();
      this._skinLutTex?.dispose();
      this._hetTex?.dispose();
    }
    this._normalTex = null;
    this._idTex = null;
    this._hairMaskTex = null;
    this._lightDetailTex = null;
    this._skinLutTex = null;
    this._hetTex = null;
    super.dispose(forceDisposeTextures);
  }
}

export function applyOutlineWidthScale(
  materials: readonly MmdStandardMaterial[],
  baseWidths: readonly number[],
  scale: number
): void {
  const clamped = Math.max(0, scale);
  for (let i = 0; i < materials.length; i++) {
    const mat = materials[i];
    if (typeof mat.outlineWidth === "number") {
      mat.outlineWidth = baseWidths[i] * clamped;
    }
  }
}
