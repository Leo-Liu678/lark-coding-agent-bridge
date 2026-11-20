import { describe, expect, it } from 'vitest';
import { AgyStreamTranslator } from '../../../src/agent/agy/stream-json';
import type { AgentEvent } from '../../../src/agent/types';

function translateAll(events: unknown[]): AgentEvent[] {
  const translator = new AgyStreamTranslator();
  const out: AgentEvent[] = [];
  for (const raw of events) {
    out.push(...translator.translate(raw));
  }
  return out;
}

describe('AgyStreamTranslator', () => {
  it('translates a real simple agy stream-json run', () => {
    const events = translateAll([
      {
        event: 'init',
        conversation_id: '10e3c561-7dfc-424e-a819-79fc62072bed',
        init: { cwd: '/tmp', tools: ['run_command'], permission_mode: 'always-proceed' },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: '10e3c561-7dfc-424e-a819-79fc62072bed',
          step_index: 0,
          state: 'DONE',
          step_type: 'user_input',
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: '10e3c561-7dfc-424e-a819-79fc62072bed',
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'hello agy',
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: '10e3c561-7dfc-424e-a819-79fc62072bed',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '\n',
          usage: { input_tokens: 8838, output_tokens: 30, thinking_tokens: 26, cache_read_tokens: 0, total_tokens: 8868 },
        },
      },
      {
        event: 'result',
        result: {
          conversation_id: '10e3c561-7dfc-424e-a819-79fc62072bed',
          status: 'SUCCESS',
          response: 'hello agy\n',
          num_turns: 1,
          usage: { input_tokens: 8838, output_tokens: 30, thinking_tokens: 26, cache_read_tokens: 0, total_tokens: 8868 },
        },
      },
    ]);

    expect(events).toEqual([
      { type: 'system', sessionId: '10e3c561-7dfc-424e-a819-79fc62072bed', cwd: '/tmp' },
      { type: 'text', delta: 'hello agy' },
      { type: 'text', delta: '\n' },
      { type: 'usage', inputTokens: 8838, outputTokens: 30, reasoningOutputTokens: 26 },
      { type: 'done', sessionId: '10e3c561-7dfc-424e-a819-79fc62072bed', terminationReason: 'normal' },
    ]);
  });

  it('translates tool call steps and sums per-step usage including cached tokens', () => {
    const events = translateAll([
      {
        event: 'init',
        conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
        init: { cwd: '/tmp', model: 'gemini-3.8-flash-low', permission_mode: 'always-proceed' },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          usage: { input_tokens: 8851, output_tokens: 115, thinking_tokens: 70, cache_read_tokens: 0, total_tokens: 8966 },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'echo agy_tool_ok' } },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'echo agy_tool_ok' },
            output: 'agy_tool_ok\r\n',
          },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
          step_index: 3,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '`agy_tool_ok`\n',
          usage: { input_tokens: 2270, output_tokens: 27, thinking_tokens: 19, cache_read_tokens: 6794, total_tokens: 2297 },
        },
      },
      {
        event: 'result',
        result: {
          conversation_id: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
          status: 'SUCCESS',
          response: '`agy_tool_ok`\n',
          num_turns: 1,
          usage: { input_tokens: 11121, output_tokens: 142, thinking_tokens: 89, cache_read_tokens: 6794, total_tokens: 11263 },
        },
      },
    ]);

    expect(events).toEqual([
      {
        type: 'system',
        sessionId: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
        cwd: '/tmp',
        model: 'gemini-3.8-flash-low',
      },
      {
        type: 'tool_use',
        id: 'step-2',
        name: 'run_command',
        input: { CommandLine: 'echo agy_tool_ok' },
      },
      {
        type: 'tool_result',
        id: 'step-2',
        output: 'agy_tool_ok\r\n',
        isError: false,
      },
      { type: 'text', delta: '`agy_tool_ok`\n' },
      {
        type: 'usage',
        inputTokens: 8851 + 2270 + 6794,
        outputTokens: 115 + 27,
        cachedInputTokens: 6794,
        reasoningOutputTokens: 70 + 19,
      },
      {
        type: 'done',
        sessionId: 'c9d30640-e019-46bf-8be7-db0fa05a8373',
        terminationReason: 'normal',
      },
    ]);
  });

  it('uses per-step usage rather than cumulative result.usage on resumed conversations', () => {
    const events = translateAll([
      {
        event: 'init',
        conversation_id: 'conv-resume',
        init: { cwd: '/tmp', model: 'gemini-3.8-flash-low' },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-resume',
          step_index: 4,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: 'hello agy\n',
          usage: { input_tokens: 9133, output_tokens: 3, thinking_tokens: 0, cache_read_tokens: 0 },
        },
      },
      {
        event: 'result',
        result: {
          conversation_id: 'conv-resume',
          status: 'SUCCESS',
          response: 'hello agy\n',
          num_turns: 2,
          // Cumulative across turn 1 + turn 2
          usage: { input_tokens: 17971, output_tokens: 33, thinking_tokens: 26, cache_read_tokens: 0 },
        },
      },
    ]);

    expect(events.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      inputTokens: 9133,
      outputTokens: 3,
    });
  });

  it('emits tool_use before tool_result when a fast tool jumps directly to DONE and handles tool errors', () => {
    const events = translateAll([
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-err',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'false' },
            error: { type: 'COMMAND_FAILED', message: 'exit status 1' },
          },
        },
      },
    ]);

    expect(events).toEqual([
      { type: 'tool_use', id: 'step-2', name: 'run_command', input: { CommandLine: 'false' } },
      { type: 'tool_result', id: 'step-2', output: '[COMMAND_FAILED] exit status 1', isError: true },
    ]);
  });

  it('falls back to result.response when no text_delta was emitted, and maps ERROR / CANCELED statuses', () => {
    expect(
      translateAll([
        {
          event: 'result',
          result: { conversation_id: 'c1', status: 'SUCCESS', response: 'fallback text' },
        },
      ]),
    ).toEqual([
      { type: 'text', delta: 'fallback text' },
      { type: 'done', sessionId: 'c1', terminationReason: 'normal' },
    ]);

    expect(
      translateAll([
        {
          event: 'result',
          result: { conversation_id: 'c2', status: 'ERROR', error: 'authentication failed' },
        },
      ]),
    ).toEqual([{ type: 'error', message: 'authentication failed', terminationReason: 'failed' }]);

    expect(
      translateAll([
        {
          event: 'result',
          result: { conversation_id: 'c3', status: 'INTERRUPTED' },
        },
      ]),
    ).toEqual([{ type: 'done', sessionId: 'c3', terminationReason: 'interrupted' }]);
  });
});
