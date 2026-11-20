import type { ModelOption } from '../models';

/**
 * Curated Antigravity CLI (`agy models`) slugs and labels.
 * Unknown well-formed slugs stored in config are still accepted via
 * `agyModelOptions(current)` so newly released models work without code changes.
 */
export const AGY_MODELS: readonly ModelOption[] = [
  { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { value: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { value: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { value: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { value: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' },
  { value: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)' },
  { value: 'gemini-4-argon-low', label: 'Gemini 4 Argon (Low)' },
  { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { value: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
  { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
  { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { value: 'gemini-pro-orchestrator-g1-pro', label: 'Orchestrator (Argon)' },
  { value: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
  { value: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
  { value: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
  { value: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  { value: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
  { value: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
  { value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  { value: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  { value: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
  { value: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
];

const AGY_MODEL_ID = /^[a-z0-9][a-z0-9._-]*$/i;

export function agyModelOptions(defaultModelValue: string, current?: string): ModelOption[] {
  const out: ModelOption[] = [
    { value: defaultModelValue, label: '跟随默认（不指定）' },
    ...AGY_MODELS,
  ];
  if (current && current !== defaultModelValue && AGY_MODEL_ID.test(current) && !out.some((m) => m.value === current)) {
    out.push({ value: current, label: current });
  }
  return out;
}

export function agyActualModelLabel(id: string): string {
  return AGY_MODELS.find((m) => m.value === id)?.label ?? id;
}
