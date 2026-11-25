import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveAppPaths } from '../../../src/config/app-paths';
import { createDefaultProfileConfig } from '../../../src/config/profile-schema';
import {
  createRootConfig,
  loadRootConfig,
  saveRootConfig,
} from '../../../src/config/profile-store';
import { readRuntimeLockMeta } from '../../../src/runtime/locks';
import { readAndPrune } from '../../../src/runtime/registry';
import { Supervisor } from '../../../src/runtime/supervisor';

const roots: string[] = [];
const started: string[] = [];
const startedAgents: string[] = [];
const disconnected: string[] = [];
let root: string;
let sup: Supervisor;

function app(id: string) {
  return { id, secret: '${APP_SECRET}', tenant: 'feishu' as const };
}

// Stub startChannel — no network, records lifecycle, returns a minimal bridge.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const stubStartChannel: any = async (deps: any) => {
  started.push(deps.appPaths.profile);
  startedAgents.push(deps.agent.id);
  return {
    channel: { botIdentity: { name: `bot-${deps.appPaths.profile}` } },
    disconnect: async () => {
      disconnected.push(deps.appPaths.profile);
    },
  };
};

beforeEach(async () => {
  started.length = 0;
  startedAgents.length = 0;
  disconnected.length = 0;
  root = await mkdtemp(join(tmpdir(), 'bridge-sup-'));
  roots.push(root);
  const configPath = join(root, 'config.json');

  // claude (cli_a), work (cli_b), dup (cli_b — same app as work).
  await mkdir(join(root, 'profiles', 'claude'), { recursive: true });
  await saveRootConfig(
    createRootConfig('claude', createDefaultProfileConfig({ agentKind: 'claude', accounts: { app: app('cli_a') } })),
    configPath,
  );
  const rc = (await loadRootConfig(configPath))!;
  for (const [name, id] of [['work', 'cli_b'], ['dup', 'cli_b']] as const) {
    await mkdir(join(root, 'profiles', name), { recursive: true });
    rc.profiles[name] = createDefaultProfileConfig({ agentKind: 'claude', accounts: { app: app(id) } });
  }
  await saveRootConfig(rc, configPath);

  sup = new Supervisor({ configPath, rootDir: root, runPreflight: false, startChannelFn: stubStartChannel });
});

afterEach(async () => {
  await sup.shutdown();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe('Supervisor', () => {
  it('starts a profile in-process and lists it online', async () => {
    await sup.startProfile('claude');
    expect(sup.isOnline('claude')).toBe(true);
    expect(started).toContain('claude');
    const list = sup.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ profile: 'claude', online: true, pid: process.pid, botName: 'bot-claude' });
  });

  it('hosts multiple profiles at once', async () => {
    await sup.startProfile('claude');
    await sup.startProfile('work');
    expect(sup.list().map((s) => s.profile).sort()).toEqual(['claude', 'work']);
  });

  it('stops one profile without affecting others or the process', async () => {
    await sup.startProfile('claude');
    await sup.startProfile('work');
    await sup.stopProfile('claude');
    expect(sup.isOnline('claude')).toBe(false);
    expect(disconnected).toContain('claude');
    expect(sup.isOnline('work')).toBe(true); // supervisor + other profile still up
  });

  it('refuses to bring up two profiles sharing one app id', async () => {
    await sup.startProfile('work'); // cli_b
    await expect(sup.startProfile('dup')).rejects.toThrow(/已被 profile/);
    expect(sup.isOnline('dup')).toBe(false);
  });

  it('startProfile is idempotent', async () => {
    await sup.startProfile('claude');
    await sup.startProfile('claude');
    expect(started.filter((p) => p === 'claude')).toHaveLength(1);
  });

  it('switches agentKind in place on restartProfile and keeps locks + process registry aligned', async () => {
    await sup.startProfile('claude');
    expect(sup.list()[0]?.agentKind).toBe('claude');
    expect(startedAgents).toEqual(['claude']);

    const configPath = join(root, 'config.json');
    const rc = (await loadRootConfig(configPath))!;
    rc.profiles.claude!.agentKind = 'agy';
    await saveRootConfig(rc, configPath);

    await sup.restartProfile('claude');

    expect(startedAgents).toEqual(['claude', 'agy']);
    expect(sup.list()[0]?.agentKind).toBe('agy');
    const appPaths = resolveAppPaths({ rootDir: root, profile: 'claude' });
    const profileMeta = await readRuntimeLockMeta(appPaths.profileLockFile);
    const appMeta = await readRuntimeLockMeta(appPaths.appLockFile('cli_a'));
    expect(profileMeta?.agentKind).toBe('agy');
    expect(appMeta?.agentKind).toBe('agy');
    const entries = readAndPrune(appPaths.userRegistryFile);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.agentKind).toBe('agy');

    // Switch back to default claude seamlessly.
    const rc2 = (await loadRootConfig(configPath))!;
    rc2.profiles.claude!.agentKind = 'claude';
    await saveRootConfig(rc2, configPath);

    await sup.restartProfile('claude');
    expect(startedAgents).toEqual(['claude', 'agy', 'claude']);
    expect(sup.list()[0]?.agentKind).toBe('claude');
    expect(readAndPrune(appPaths.userRegistryFile)[0]?.agentKind).toBe('claude');
  });
});
