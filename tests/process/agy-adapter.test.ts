import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgyAdapter } from '../../src/agent/agy/adapter.js';
import type { AgentEvent } from '../../src/agent/types.js';

interface FakeBinary {
  path: string;
  dir: string;
  recordPath: string;
}

describe('AgyAdapter process contract', () => {
  const cleanup: string[] = [];

  afterEach(async () => {
    await Promise.all(
      cleanup.splice(0).map((dir) =>
        rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }),
      ),
    );
  });

  it('spawns a fresh run with stream-json args and prefixed bridge prompt via stdin', async () => {
    const fake = await createFakeAgy({
      lines: [
        {
          event: 'init',
          conversation_id: 'conv-fresh',
          init: { cwd: '/tmp', model: 'gemini-4-neon-high', permission_mode: 'always-proceed' },
        },
        {
          event: 'step_update',
          step_update: {
            conversation_id: 'conv-fresh',
            step_index: 1,
            state: 'ACTIVE',
            step_type: 'agent_response',
            text_delta: 'hello ',
          },
        },
        {
          event: 'step_update',
          step_update: {
            conversation_id: 'conv-fresh',
            step_index: 1,
            state: 'DONE',
            step_type: 'agent_response',
            text_delta: 'world',
            usage: { input_tokens: 100, output_tokens: 10, thinking_tokens: 4, cache_read_tokens: 20 },
          },
        },
        {
          event: 'result',
          result: {
            conversation_id: 'conv-fresh',
            status: 'SUCCESS',
            response: 'hello world',
            num_turns: 1,
          },
        },
      ],
    });
    cleanup.push(fake.dir);

    const adapter = new AgyAdapter({ binary: fake.path });
    const run = adapter.run({
      runId: 'run-fresh',
      prompt: 'hello',
      cwd: fake.dir,
      model: 'gemini-4-neon-high',
      effort: 'high',
    });

    expect(run.runId).toBe('run-fresh');
    expect(await collect(run.events)).toEqual([
      { type: 'system', sessionId: 'conv-fresh', cwd: '/tmp', model: 'gemini-4-neon-high' },
      { type: 'text', delta: 'hello ' },
      { type: 'text', delta: 'world' },
      {
        type: 'usage',
        inputTokens: 120,
        outputTokens: 10,
        cachedInputTokens: 20,
        reasoningOutputTokens: 4,
      },
      { type: 'done', sessionId: 'conv-fresh', terminationReason: 'normal' },
    ]);
    expect(await run.waitForExit(2000)).toBe(true);

    const record = await readRecord(fake.recordPath);
    expect(await realpath(record.cwd)).toBe(await realpath(fake.dir));
    expect(record.env.LARK_CHANNEL).toBe('1');
    expect(record.argv).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--model',
      'gemini-4-neon-high',
      '--effort',
      'high',
    ]);
    const stdinMsg = JSON.parse(record.stdin.trim()) as { event: string; message: { content: string } };
    expect(stdinMsg.event).toBe('user');
    expect(stdinMsg.message.content).toContain('lark-channel-bridge 运行约定');
    expect(stdinMsg.message.content).toContain('hello');
  });

  it('passes --conversation when resuming an existing session', async () => {
    const fake = await createFakeAgy({
      lines: [
        { event: 'result', result: { conversation_id: 'conv-42', status: 'SUCCESS', response: 'resumed' } },
      ],
    });
    cleanup.push(fake.dir);

    const run = new AgyAdapter({ binary: fake.path }).run({
      runId: 'run-resume',
      prompt: 'continue',
      cwd: fake.dir,
      sessionId: 'conv-42',
    });

    expect(await collect(run.events)).toEqual([
      { type: 'text', delta: 'resumed' },
      { type: 'done', sessionId: 'conv-42', terminationReason: 'normal' },
    ]);
    const record = await readRecord(fake.recordPath);
    expect(record.argv).toContain('--conversation');
    expect(record.argv).toContain('conv-42');
  });

  it('surfaces non-zero exit with stderr when no result event was emitted', async () => {
    const fake = await createFakeAgy({
      stderr: 'authentication required\n',
      exitCode: 1,
    });
    cleanup.push(fake.dir);

    const run = new AgyAdapter({ binary: fake.path }).run({
      runId: 'run-fail',
      prompt: 'hi',
      cwd: fake.dir,
    });

    const events = await collect(run.events);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      terminationReason: 'failed',
    });
    expect((events[0] as { message: string }).message).toContain('authentication required');
  });

  it('reports interrupted when stop() terminates a running agy process', async () => {
    const fake = await createFakeAgy({
      lines: [{ event: 'init', conversation_id: 'conv-stop', init: { cwd: '/tmp' } }],
      hangMs: 10_000,
    });
    cleanup.push(fake.dir);

    const run = new AgyAdapter({ binary: fake.path, stopGraceMs: 500 }).run({
      runId: 'run-stop',
      prompt: 'long task',
      cwd: fake.dir,
    });

    const collected: AgentEvent[] = [];
    for await (const evt of run.events) {
      collected.push(evt);
      if (evt.type === 'system') {
        await run.stop();
      }
    }

    expect(collected).toEqual([
      { type: 'system', sessionId: 'conv-stop', cwd: '/tmp' },
      { type: 'done', sessionId: 'conv-stop', terminationReason: 'interrupted' },
    ]);
  });

  it('rejects prepareRun when the configured binary does not exist', async () => {
    const adapter = new AgyAdapter({ binary: '/nonexistent/agy-binary-xyz' });
    await expect(adapter.prepareRun()).rejects.toThrow(/agy binary check failed/);
  });
});

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const evt of events) out.push(evt);
  return out;
}

async function createFakeAgy(spec: {
  lines?: unknown[];
  stderr?: string;
  exitCode?: number;
  hangMs?: number;
}): Promise<FakeBinary> {
  const dir = await mkdtemp(join(tmpdir(), 'lark-agy-test-'));
  const recordPath = join(dir, 'record.json');
  const scriptPath = join(dir, 'fake-agy.mjs');
  const script = `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const stdin = Buffer.concat(chunks).toString('utf8');
writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: { LARK_CHANNEL: process.env.LARK_CHANNEL },
  stdin,
}));
const lines = ${JSON.stringify(spec.lines ?? [])};
for (const line of lines) {
  process.stdout.write(JSON.stringify(line) + '\\n');
}
const stderr = ${JSON.stringify(spec.stderr ?? '')};
if (stderr) process.stderr.write(stderr);
const hangMs = ${JSON.stringify(spec.hangMs ?? 0)};
if (hangMs > 0) {
  process.on('SIGTERM', () => process.exit(143));
  setTimeout(() => process.exit(${JSON.stringify(spec.exitCode ?? 0)}), hangMs);
} else {
  process.exit(${JSON.stringify(spec.exitCode ?? 0)});
}
`;
  await writeFile(scriptPath, script, 'utf8');
  await chmod(scriptPath, 0o755);
  return { path: scriptPath, dir, recordPath };
}

async function readRecord(path: string): Promise<{
  argv: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  stdin: string;
}> {
  return JSON.parse(await readFile(path, 'utf8'));
}
