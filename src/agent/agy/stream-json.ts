import type { AgentEvent } from '../types';

interface AgyUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

interface AgyToolError {
  type?: string;
  message?: string;
}

interface AgyToolInfo {
  name?: string;
  parameters?: unknown;
  output?: unknown;
  error?: AgyToolError | string;
}

interface AgySubagentEntry {
  type_name?: string;
  role?: string;
  conversation_id?: string;
}

interface AgyStepUpdate {
  conversation_id?: string;
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  text_delta?: string;
  thinking_delta?: string;
  duration_seconds?: number;
  usage?: AgyUsage;
  tool_info?: AgyToolInfo;
  subagent_info?: {
    subagents?: AgySubagentEntry[];
  };
}

interface AgyInitPayload {
  cwd?: string;
  model?: string;
  agent?: string;
  permission_mode?: string;
  tools?: string[];
}

interface AgyResultPayload {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: AgyUsage;
  finished_reason?: string;
}

interface AgyRawEvent {
  event?: string;
  conversation_id?: string;
  init?: AgyInitPayload;
  step_update?: AgyStepUpdate;
  result?: AgyResultPayload;
}

interface UsageAccumulator {
  seen: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningOutputTokens: number;
}

function emptyUsage(): UsageAccumulator {
  return {
    seen: false,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(acc: UsageAccumulator, raw: AgyUsage | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const input = typeof raw.input_tokens === 'number' ? raw.input_tokens : 0;
  const output = typeof raw.output_tokens === 'number' ? raw.output_tokens : 0;
  const cached = typeof raw.cache_read_tokens === 'number' ? raw.cache_read_tokens : 0;
  const thinking = typeof raw.thinking_tokens === 'number' ? raw.thinking_tokens : 0;
  if (
    raw.input_tokens === undefined &&
    raw.output_tokens === undefined &&
    raw.cache_read_tokens === undefined &&
    raw.thinking_tokens === undefined
  ) {
    return;
  }
  acc.seen = true;
  // agy reports `input_tokens` excluding `cache_read_tokens` (total_tokens = input + output).
  // Bridge usage events follow the convention where `inputTokens` includes cached tokens.
  acc.inputTokens += input + cached;
  acc.outputTokens += output;
  acc.cachedInputTokens += cached;
  acc.reasoningOutputTokens += thinking;
}

function toUsageEvent(acc: UsageAccumulator): AgentEvent {
  return {
    type: 'usage',
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    ...(acc.cachedInputTokens > 0 ? { cachedInputTokens: acc.cachedInputTokens } : {}),
    ...(acc.reasoningOutputTokens > 0 ? { reasoningOutputTokens: acc.reasoningOutputTokens } : {}),
  };
}

function formatToolError(err: AgyToolError | string): string {
  if (typeof err === 'string') return err;
  const parts: string[] = [];
  if (err.type) parts.push(`[${err.type}]`);
  if (err.message) parts.push(err.message);
  return parts.join(' ') || 'tool failed';
}

function formatToolOutput(info: AgyToolInfo | undefined): { output: string; isError: boolean } {
  const rawOutput =
    typeof info?.output === 'string'
      ? info.output
      : info?.output !== undefined
        ? JSON.stringify(info.output)
        : '';
  if (info?.error) {
    const errText = formatToolError(info.error);
    return {
      output: rawOutput ? `${errText}\n${rawOutput}` : errText,
      isError: true,
    };
  }
  return { output: rawOutput, isError: false };
}

/**
 * Stateful translator for `agy --output-format stream-json` NDJSON events.
 *
 * Keeps per-turn state so:
 *   - fast tool calls that jump straight to `DONE` still emit `tool_use` before `tool_result`;
 *   - per-turn token usage sums `step_update` deltas instead of double-counting cumulative
 *     `result.usage` on resumed conversations (`--conversation <id>`);
 *   - responses that arrive only in `result.response` (without `text_delta`) are not lost.
 */
export class AgyStreamTranslator {
  private conversationId: string | undefined;
  private emittedText = false;
  private readonly startedTools = new Set<string>();
  private fallbackToolSeq = 0;
  private stepUsage = emptyUsage();
  private terminalEmitted = false;

  get lastConversationId(): string | undefined {
    return this.conversationId;
  }

  get finished(): boolean {
    return this.terminalEmitted;
  }

  *translate(raw: unknown): Generator<AgentEvent> {
    if (!raw || typeof raw !== 'object') return;
    const evt = raw as AgyRawEvent;

    if (typeof evt.conversation_id === 'string' && evt.conversation_id) {
      this.conversationId = evt.conversation_id;
    }

    if (evt.event === 'init') {
      const init = evt.init ?? {};
      yield {
        type: 'system',
        ...(this.conversationId ? { sessionId: this.conversationId } : {}),
        ...(typeof init.cwd === 'string' && init.cwd ? { cwd: init.cwd } : {}),
        ...(typeof init.model === 'string' && init.model ? { model: init.model } : {}),
      };
      return;
    }

    if (evt.event === 'step_update' && evt.step_update) {
      const step = evt.step_update;
      if (typeof step.conversation_id === 'string' && step.conversation_id) {
        this.conversationId = step.conversation_id;
      }

      if (step.state === 'DONE' && step.usage) {
        addUsage(this.stepUsage, step.usage);
      }

      if (step.step_type === 'agent_response') {
        if (typeof step.thinking_delta === 'string' && step.thinking_delta) {
          yield { type: 'thinking', delta: step.thinking_delta };
        }
        if (typeof step.text_delta === 'string' && step.text_delta) {
          this.emittedText = true;
          yield { type: 'text', delta: step.text_delta };
        }
        return;
      }

      if (step.step_type === 'tool') {
        const toolId =
          typeof step.step_index === 'number'
            ? `step-${step.step_index}`
            : `tool-${++this.fallbackToolSeq}`;
        const toolName = step.tool_info?.name || step.tool_name || 'tool';

        if (!this.startedTools.has(toolId)) {
          this.startedTools.add(toolId);
          yield {
            type: 'tool_use',
            id: toolId,
            name: toolName,
            input: step.tool_info?.parameters ?? {},
          };
        }

        if (Array.isArray(step.subagent_info?.subagents)) {
          for (const sub of step.subagent_info.subagents) {
            const label = [sub.type_name, sub.role].filter(Boolean).join(': ');
            yield {
              type: 'subagent_activity',
              parentToolUseId: toolId,
              ...(sub.type_name ? { tool: sub.type_name } : {}),
              ...(label ? { description: label } : {}),
              at: Date.now(),
            };
          }
        }

        const isTerminalStep =
          step.state === 'DONE' || step.state === 'ERROR' || step.state === 'FAILED';
        if (isTerminalStep) {
          const formatted = formatToolOutput(step.tool_info);
          yield {
            type: 'tool_result',
            id: toolId,
            output: formatted.output,
            isError: formatted.isError || step.state === 'ERROR' || step.state === 'FAILED',
          };
        }
        return;
      }

      return;
    }

    if (evt.event === 'result' && evt.result) {
      const res = evt.result;
      if (typeof res.conversation_id === 'string' && res.conversation_id) {
        this.conversationId = res.conversation_id;
      }

      let usageAcc = this.stepUsage;
      if (!usageAcc.seen && res.usage) {
        const fallback = emptyUsage();
        addUsage(fallback, res.usage);
        if (
          fallback.seen &&
          (fallback.inputTokens > 0 || fallback.outputTokens > 0 || fallback.cachedInputTokens > 0)
        ) {
          usageAcc = fallback;
        }
      }
      if (usageAcc.seen) {
        yield toUsageEvent(usageAcc);
      }

      this.terminalEmitted = true;
      const status = (res.status ?? '').toUpperCase();
      if (status === 'SUCCESS') {
        if (!this.emittedText && typeof res.response === 'string' && res.response) {
          this.emittedText = true;
          yield { type: 'text', delta: res.response };
        }
        yield {
          type: 'done',
          ...(this.conversationId ? { sessionId: this.conversationId } : {}),
          terminationReason: 'normal',
        };
        return;
      }

      if (status === 'INTERRUPTED' || status === 'CANCELED') {
        yield {
          type: 'done',
          ...(this.conversationId ? { sessionId: this.conversationId } : {}),
          terminationReason: 'interrupted',
        };
        return;
      }

      const detail =
        (typeof res.error === 'string' && res.error.trim()) ||
        (status ? `agy run ended with status ${status}` : 'agy run failed');
      yield {
        type: 'error',
        message: detail,
        terminationReason: 'failed',
      };
    }
  }
}
