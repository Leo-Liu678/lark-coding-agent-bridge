import { CLAUDE_DEFAULT_PERMISSION_MODE, type AgentRunOptions } from '../types';

/**
 * Build CLI arguments for `agy` headless streaming mode.
 * Prompts are never placed in argv — they are written as NDJSON `user` events
 * on stdin so special characters survive shell shims on every platform.
 */
export function buildAgyArgs(opts: AgentRunOptions): string[] {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];

  // Non-admin gated runs without an interactive approval hook fail closed into
  // plan mode instead of auto-approving side-effecting tools.
  const permissionMode = opts.approvals ? 'plan' : (opts.permissionMode ?? CLAUDE_DEFAULT_PERMISSION_MODE);
  if (permissionMode === 'bypassPermissions') {
    args.push('--dangerously-skip-permissions');
  } else if (permissionMode === 'acceptEdits') {
    args.push('--mode', 'accept-edits');
  } else if (permissionMode === 'plan') {
    args.push('--mode', 'plan');
  }

  if (opts.sessionId) args.push('--conversation', opts.sessionId);
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);

  return args;
}

/** Encode one prompt as an `agy --input-format stream-json` user event line. */
export function encodeAgyUserMessage(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
}
