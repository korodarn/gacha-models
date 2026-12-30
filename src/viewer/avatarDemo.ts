import type { ExpressionPresetId } from "./types";

export interface AvatarDemoPhase {
  id: string;
  label: string;
  caption: string;
  durationMs: number;
  expression?: ExpressionPresetId;
  expressionWeight?: number;
  gesture?: string;
  audioUrl?: string;
}

export const ZHUANG_FANGYI_ID = "ake:zhuang-fangyi";
export const ZHUANG_FANGYI_DEMO_AUDIO_URL =
  "/assets-store/demo/zhuang-fangyi-honorary-medal.wav";

export const AVATAR_DEMO_PHASES: readonly AvatarDemoPhase[] = [
  {
    id: "greet",
    label: "Greeting",
    caption: "Wave right hand with a warm happy expression.",
    durationMs: 2600,
    expression: "happy",
    expressionWeight: 0.85,
    gesture: "wave_r",
  },
  {
    id: "speak",
    label: "Speaking · Honorary Medal",
    caption: "Live Web Audio amplitude lip-sync matched to Zhuang Fangyi's voice clip.",
    durationMs: 12400,
    expression: "neutral",
    expressionWeight: 0.9,
    audioUrl: ZHUANG_FANGYI_DEMO_AUDIO_URL,
  },
  {
    id: "nod",
    label: "Nod",
    caption: "Affirmative double head nod.",
    durationMs: 2200,
    expression: "happy",
    expressionWeight: 0.5,
    gesture: "nod",
  },
  {
    id: "shake_head",
    label: "Shake Head",
    caption: "Gentle side-to-side head shake.",
    durationMs: 2200,
    expression: "neutral",
    expressionWeight: 0.9,
    gesture: "shake_head",
  },
  {
    id: "ponder",
    label: "Ponder",
    caption: "Head tilt & sway, wandering eye gaze, and hand raised thoughtfully.",
    durationMs: 3600,
    expression: "sad",
    expressionWeight: 0.35,
    gesture: "ponder",
  },
  {
    id: "laugh_forward",
    label: "Laugh Forward",
    caption: "Happy laugh with rhythmic forward lean and hand gesture.",
    durationMs: 2800,
    expression: "happy",
    expressionWeight: 0.95,
    gesture: "laugh_forward",
  },
  {
    id: "laugh_back",
    label: "Laugh Back",
    caption: "Joyful laugh leaning back with lively shoulder shake.",
    durationMs: 2800,
    expression: "happy",
    expressionWeight: 0.95,
    gesture: "laugh_back",
  },
  {
    id: "expr_shy",
    label: "Expression · Shy",
    caption: "Shy facial expression preset.",
    durationMs: 2200,
    expression: "shy",
    expressionWeight: 0.95,
    gesture: "idle",
  },
  {
    id: "expr_surprised",
    label: "Expression · Surprised",
    caption: "Surprised facial expression preset.",
    durationMs: 2200,
    expression: "surprised",
    expressionWeight: 0.95,
    gesture: "idle",
  },
  {
    id: "expr_wink",
    label: "Expression · Wink",
    caption: "Wink facial expression preset.",
    durationMs: 2200,
    expression: "wink",
    expressionWeight: 1.0,
    gesture: "idle",
  },
  {
    id: "expr_angry",
    label: "Expression · Angry",
    caption: "Angry facial expression preset.",
    durationMs: 2200,
    expression: "angry",
    expressionWeight: 0.9,
    gesture: "idle",
  },
  {
    id: "expr_sad",
    label: "Expression · Sad",
    caption: "Sad facial expression preset.",
    durationMs: 2200,
    expression: "sad",
    expressionWeight: 0.85,
    gesture: "idle",
  },
  {
    id: "reset",
    label: "Neutral Idle",
    caption: "Returning to neutral breathing and blink idle.",
    durationMs: 2000,
    expression: "neutral",
    expressionWeight: 0.9,
    gesture: "idle",
  },
];
