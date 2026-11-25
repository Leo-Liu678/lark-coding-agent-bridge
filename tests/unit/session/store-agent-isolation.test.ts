import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore } from '../../../src/session/store';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('SessionStore agent isolation', () => {
  it('treats legacy entries without agentId as claude and never resumes them for agy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bridge-session-agent-'));
    dirs.push(dir);
    const file = join(dir, 'sessions.json');
    await writeFile(
      file,
      JSON.stringify({
        'chat-1': {
          sessionId: 'claude-legacy-uuid',
          cwd: '/repo',
          updatedAt: Date.now(),
        },
      }),
      'utf8',
    );

    const store = new SessionStore(file);
    await store.load();

    expect(store.resumeFor('chat-1', '/repo', 'claude')).toBe('claude-legacy-uuid');
    expect(store.resumeFor('chat-1', '/repo', 'agy')).toBeUndefined();
    expect(store.getForAgent('chat-1', 'claude')?.sessionId).toBe('claude-legacy-uuid');
    expect(store.getForAgent('chat-1', 'agy')).toBeUndefined();
  });

  it('persists and reloads agentId so switching between agy and claude isolates sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bridge-session-agent-'));
    dirs.push(dir);
    const file = join(dir, 'sessions.json');

    const store = new SessionStore(file);
    store.set('chat-1', 'agy-conv-123', '/repo', 'agy');
    await store.flush();

    const reloaded = new SessionStore(file);
    await reloaded.load();
    expect(reloaded.resumeFor('chat-1', '/repo', 'agy')).toBe('agy-conv-123');
    expect(reloaded.resumeFor('chat-1', '/repo', 'claude')).toBeUndefined();
    expect(reloaded.getForAgent('chat-1', 'agy')?.sessionId).toBe('agy-conv-123');
    expect(reloaded.getForAgent('chat-1', 'claude')).toBeUndefined();
  });
});
