import { describe, expect, it } from 'vitest';
import { buildAgyArgs, encodeAgyUserMessage } from '../../../src/agent/agy/argv';

describe('buildAgyArgs', () => {
  it('uses bidirectional stream-json and bypass permissions by default', () => {
    const args = buildAgyArgs({ runId: 'r1', prompt: 'hello', cwd: '/tmp' });
    expect(args).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
    ]);
    expect(args).not.toContain('hello');
  });

  it('maps acceptEdits, plan, and default permission modes', () => {
    expect(buildAgyArgs({ runId: 'r1', prompt: 'hi', cwd: '/tmp', permissionMode: 'acceptEdits' })).toContain(
      'accept-edits',
    );
    expect(buildAgyArgs({ runId: 'r1', prompt: 'hi', cwd: '/tmp', permissionMode: 'plan' })).toContain('plan');
    const defArgs = buildAgyArgs({ runId: 'r1', prompt: 'hi', cwd: '/tmp', permissionMode: 'default' });
    expect(defArgs).not.toContain('--dangerously-skip-permissions');
    expect(defArgs).not.toContain('--mode');
  });

  it('fails closed to plan mode when approvals are required', () => {
    const args = buildAgyArgs({
      runId: 'r1',
      prompt: 'hi',
      cwd: '/tmp',
      permissionMode: 'bypassPermissions',
      approvals: {
        decide: async () => ({ decision: 'deny', reason: 'test' }),
      },
    });
    expect(args).toContain('--mode');
    expect(args).toContain('plan');
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('forwards conversation resume, model, and effort flags', () => {
    const args = buildAgyArgs({
      runId: 'r1',
      prompt: 'hi',
      cwd: '/tmp',
      sessionId: 'conv-123',
      model: 'gemini-4-neon-high',
      effort: 'xhigh',
    });
    expect(args).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--conversation',
      'conv-123',
      '--model',
      'gemini-4-neon-high',
      '--effort',
      'xhigh',
    ]);
  });

  it('encodes prompt as a single NDJSON user event line', () => {
    const line = encodeAgyUserMessage('hello\n<bridge_context>world</bridge_context>');
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      event: 'user',
      message: { content: 'hello\n<bridge_context>world</bridge_context>' },
    });
  });
});
