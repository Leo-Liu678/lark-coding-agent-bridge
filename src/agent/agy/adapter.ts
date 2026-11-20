import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { log } from '../../core/logger';
import { mergeProcessEnv, spawnProcess, type SpawnedProcessByStdio } from '../../platform/spawn';
import { SpawnFailed } from '../../runtime/errors';
import { prefixBridgeSystemPrompt } from '../bridge-system-prompt';
import { buildLarkChannelEnv, type LarkChannelEnvContext } from '../lark-channel-env';
import { checkAgentAvailability, type AgentAvailability } from '../preflight';
import { isAlive, listDescendants, signalAll } from '../process-tree';
import type {
  AgentAdapter,
  AgentBotIdentity,
  AgentEvent,
  AgentRun,
  AgentRunOptions,
} from '../types';
import { buildAgyArgs, encodeAgyUserMessage } from './argv';
import { AgyStreamTranslator } from './stream-json';

export interface AgyAdapterOptions {
  binary?: string;
  larkChannel?: LarkChannelEnvContext;
  stopGraceMs?: number;
}

type AgyChild = SpawnedProcessByStdio<Writable, Readable, Readable>;

export class AgyAdapter implements AgentAdapter {
  readonly id = 'agy';
  readonly displayName = 'Antigravity CLI';

  private readonly binary: string;
  private readonly larkChannel: LarkChannelEnvContext | undefined;
  private readonly defaultStopGraceMs: number;
  private botIdentity: AgentBotIdentity | undefined;

  constructor(opts: AgyAdapterOptions = {}) {
    this.binary = opts.binary ?? process.env.LARK_CHANNEL_AGY_BIN ?? 'agy';
    this.larkChannel = opts.larkChannel;
    this.defaultStopGraceMs = opts.stopGraceMs ?? 5000;
  }

  setBotIdentity(identity: AgentBotIdentity): void {
    this.botIdentity = identity;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.checkAvailability()).ok;
  }

  async checkAvailability(): Promise<AgentAvailability> {
    return checkAgentAvailability({
      agentId: 'agy',
      agentName: 'Antigravity CLI',
      command: this.binary,
      binaryPath: this.binary,
    });
  }

  async prepareRun(): Promise<void> {
    const availability = await this.checkAvailability();
    if (!availability.ok) {
      throw new SpawnFailed(
        'agy binary check failed',
        availability.error,
        availability.diagnostic.code,
        availability.diagnostic,
      );
    }
  }

  run(opts: AgentRunOptions): AgentRun {
    if (!opts.cwd) {
      throw new Error('cwd is required for AgyAdapter.run');
    }

    const args = buildAgyArgs(opts);
    const child = spawnProcess(this.binary, args, {
      cwd: opts.cwd,
      env: mergeProcessEnv(process.env, buildLarkChannelEnv(this.larkChannel)),
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as AgyChild;

    log.info('agent', 'spawn', {
      agent: 'agy',
      pid: child.pid ?? null,
      cwd: opts.cwd,
      hasSession: Boolean(opts.sessionId),
      promptChars: opts.prompt.length,
      model: opts.model,
      effort: opts.effort,
    });

    const stderrChunks: Buffer[] = [];
    let runtimeError: Error | null = null;
    let stderrBuffer = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
      stderrBuffer += chunk.toString('utf8');
      let nl = stderrBuffer.indexOf('\n');
      while (nl !== -1) {
        const line = stderrBuffer.slice(0, nl);
        stderrBuffer = stderrBuffer.slice(nl + 1);
        if (line.trim()) log.warn('agent', 'stderr', { agent: 'agy', line });
        nl = stderrBuffer.indexOf('\n');
      }
    });

    child.on('error', (err) => {
      runtimeError = err;
    });
    child.on('exit', (code, signal) => {
      log.info('agent', 'exit', { agent: 'agy', pid: child.pid ?? null, code, signal });
    });
    child.stdin.on('error', (err) => {
      log.warn('agent', 'stdin-error', { agent: 'agy', pid: child.pid ?? null, err: err.message });
    });

    const promptWithSystem = prefixBridgeSystemPrompt(opts.prompt, this.botIdentity);
    child.stdin.write(encodeAgyUserMessage(promptWithSystem), 'utf8');
    child.stdin.end();

    const stopGraceMs = opts.stopGraceMs ?? this.defaultStopGraceMs;
    let stopRequested = false;

    return {
      runId: opts.runId,
      pid: child.pid,
      events: createEventStream(child, stderrChunks, () => runtimeError, () => stopRequested),
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        stopRequested = true;
        const descendants = child.pid ? listDescendants(child.pid) : [];
        log.info('agent', 'stop-sigterm', {
          agent: 'agy',
          pid: child.pid ?? null,
          graceMs: stopGraceMs,
          descendants: descendants.length,
        });
        child.kill('SIGTERM');
        signalAll(descendants, 'SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            const survivors = descendants.filter(isAlive);
            if (child.exitCode === null && child.signalCode === null) {
              if (child.pid) survivors.push(...listDescendants(child.pid));
              log.warn('agent', 'stop-sigkill', {
                agent: 'agy',
                pid: child.pid ?? null,
                graceMs: stopGraceMs,
                reason: 'grace-period-expired',
                descendants: survivors.length,
              });
              child.kill('SIGKILL');
            } else if (survivors.length > 0) {
              log.warn('agent', 'stop-sigkill-descendants', { agent: 'agy', count: survivors.length });
            }
            signalAll(survivors, 'SIGKILL');
            resolve();
          }, stopGraceMs);
          child.once('exit', () => {
            if (descendants.some(isAlive)) return;
            clearTimeout(timer);
            resolve();
          });
        });
      },
      waitForExit(timeoutMs: number): Promise<boolean> {
        if (child.exitCode !== null || child.signalCode !== null) {
          return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
          const onExit = (): void => {
            clearTimeout(timer);
            resolve(true);
          };
          const timer = setTimeout(() => {
            child.removeListener('exit', onExit);
            resolve(false);
          }, timeoutMs);
          child.once('exit', onExit);
        });
      },
    };
  }
}

async function* createEventStream(
  child: AgyChild,
  stderrChunks: Buffer[],
  getError: () => Error | null,
  wasStopped: () => boolean,
): AsyncGenerator<AgentEvent> {
  if (!child.pid) {
    const err = getError();
    yield {
      type: 'error',
      message: err ? `failed to spawn agy: ${err.message}` : 'spawn returned no pid',
      terminationReason: 'failed',
    };
    return;
  }

  const translator = new AgyStreamTranslator();
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let sawStdout = false;
  let silentExitTimer: ReturnType<typeof setTimeout> | undefined;
  const closeSilentStdout = (): void => {
    silentExitTimer = setTimeout(() => {
      if (!sawStdout && !child.stdout.readableEnded) child.stdout.destroy();
    }, 50);
  };
  child.once('exit', closeSilentStdout);

  try {
    for await (const line of rl) {
      sawStdout = true;
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      for (const evt of translator.translate(parsed)) {
        yield evt;
        if (evt.type === 'done' || evt.type === 'error') return;
      }
    }
  } finally {
    child.removeListener('exit', closeSilentStdout);
    if (silentExitTimer) clearTimeout(silentExitTimer);
    rl.close();
  }

  if (translator.finished) return;

  const exitCode = await new Promise<number | null>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(child.exitCode);
      return;
    }
    child.once('exit', (code) => resolve(code));
  });

  if (wasStopped()) {
    yield {
      type: 'done',
      ...(translator.lastConversationId ? { sessionId: translator.lastConversationId } : {}),
      terminationReason: 'interrupted',
    };
    return;
  }

  const runtimeError = getError();
  if (runtimeError) {
    yield {
      type: 'error',
      message: `agy runtime error: ${runtimeError.message}`,
      terminationReason: 'failed',
    };
    return;
  }

  if (exitCode !== 0 && exitCode !== null) {
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    const detail = stderr ? `: ${stderr.slice(0, 500)}` : '';
    yield {
      type: 'error',
      message: `agy exited with code ${exitCode}${detail}`,
      terminationReason: 'failed',
    };
    return;
  }

  yield {
    type: 'done',
    ...(translator.lastConversationId ? { sessionId: translator.lastConversationId } : {}),
    terminationReason: 'normal',
  };
}
