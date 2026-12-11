import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  matchSkillPrefix,
  resolveSkillInvocations,
  skillInvocationInstruction,
} from '../../../src/bot/skill-invocation.js';

function skillDir(name: string, raw: string): { name: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), 'skill-invocation-'));
  mkdirSync(join(root, name));
  const path = join(root, name, 'SKILL.md');
  writeFileSync(path, raw);
  return { name, path };
}

const BRO = skillDir(
  'bro',
  '---\nname: bro\ndescription: Restate plainly.\ndisable-model-invocation: true\n---\n\nRestate your last message. Reply in Chinese.\n',
);

describe('matchSkillPrefix', () => {
  it('matches a known skill name standing alone at the start, case-insensitively', () => {
    expect(matchSkillPrefix('/bro', [BRO])).toBe(BRO);
    expect(matchSkillPrefix('  /Bro 原话是什么', [BRO])).toBe(BRO);
    expect(matchSkillPrefix('/bro\n多行', [BRO])).toBe(BRO);
  });

  it('ignores unknown names, glued words and prefixes not at the start', () => {
    expect(matchSkillPrefix('/status', [BRO])).toBeUndefined();
    expect(matchSkillPrefix('/brother 你好', [BRO])).toBeUndefined();
    expect(matchSkillPrefix('/bro帮我', [BRO])).toBeUndefined();
    expect(matchSkillPrefix('帮我 /bro', [BRO])).toBeUndefined();
    expect(matchSkillPrefix('bro', [BRO])).toBeUndefined();
  });

  it('prefers the first skill listed under a name', () => {
    const other = { name: 'bro', path: '/elsewhere/bro/SKILL.md' };
    expect(matchSkillPrefix('/bro', [BRO, other])).toBe(BRO);
  });
});

describe('resolveSkillInvocations', () => {
  it('reads the body of each invoked skill once, frontmatter left out', async () => {
    const invocations = await resolveSkillInvocations(['/bro', '/bro 再说一遍', '普通消息'], [BRO]);
    expect(invocations).toEqual([
      { name: 'bro', path: BRO.path, body: 'Restate your last message. Reply in Chinese.' },
    ]);
  });

  it('leaves a long body on disk for the agent to read', async () => {
    const big = skillDir('big', `---\nname: big\n---\n${'x'.repeat(20_000)}`);
    const [invocation] = await resolveSkillInvocations(['/big 做事'], [big]);
    expect(invocation).toEqual({ name: 'big', path: big.path });
  });

  it('skips a skill whose file cannot be read', async () => {
    const gone = { name: 'gone', path: '/nonexistent/gone/SKILL.md' };
    expect(await resolveSkillInvocations(['/gone'], [gone])).toEqual([]);
  });
});

describe('skillInvocationInstruction', () => {
  it('carries the skill body and says the prefix is an invocation', () => {
    const text = skillInvocationInstruction({ name: 'bro', path: BRO.path, body: 'Reply in Chinese.' });
    expect(text).toContain('「/bro」');
    expect(text).toContain(BRO.path);
    expect(text).toContain('Reply in Chinese.');
  });

  it('points at the file when the body was left out', () => {
    const text = skillInvocationInstruction({ name: 'big', path: '/s/big/SKILL.md' });
    expect(text).toContain('/s/big/SKILL.md');
    expect(text).toContain('读取');
  });
});
