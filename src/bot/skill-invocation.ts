import { readFile } from 'node:fs/promises';
import { log } from '../core/logger';

/**
 * 技能前缀: a message that opens with `/<skill>` names a skill the user wants
 * run. The agent never sees it as a slash command — the bridge wraps the text
 * in its own sections — and a skill marked `disable-model-invocation` is not
 * even listed to the agent, so the bridge reads the skill itself and hands its
 * body over as an instruction for the turn.
 */

export interface InvocableSkill {
  name: string;
  path: string;
}

export interface SkillInvocation {
  name: string;
  path: string;
  /** The SKILL.md body, frontmatter left out; absent when too long to inline. */
  body?: string;
}

const PREFIX = /^\s*\/([A-Za-z][\w:.-]*)(?=\s|$)/;
const MAX_INLINE_CHARS = 8_000;

export function matchSkillPrefix<T extends InvocableSkill>(text: string, skills: readonly T[]): T | undefined {
  const m = PREFIX.exec(text);
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  return skills.find((skill) => skill.name.toLowerCase() === name);
}

/** The skills `texts` open with, each read once; unreadable ones are left out. */
export async function resolveSkillInvocations(
  texts: readonly string[],
  skills: readonly InvocableSkill[],
): Promise<SkillInvocation[]> {
  const invoked = new Map<string, InvocableSkill>();
  for (const text of texts) {
    const skill = matchSkillPrefix(text, skills);
    if (skill && !invoked.has(skill.path)) invoked.set(skill.path, skill);
  }
  const resolved = await Promise.all(
    [...invoked.values()].map(async (skill): Promise<SkillInvocation | undefined> => {
      let raw: string;
      try {
        raw = await readFile(skill.path, 'utf8');
      } catch (err) {
        log.warn('skill-invocation', 'read-failed', { skill: skill.name, err: String(err) });
        return undefined;
      }
      const body = raw.replace(/^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, '').trim();
      return body.length <= MAX_INLINE_CHARS
        ? { name: skill.name, path: skill.path, body }
        : { name: skill.name, path: skill.path };
    }),
  );
  return resolved.filter((inv): inv is SkillInvocation => inv !== undefined);
}

export function skillInvocationInstruction(inv: SkillInvocation): string {
  const head =
    `消息开头的「/${inv.name}」是用户点名调用技能「${inv.name}」（${inv.path}），不是普通文字；` +
    `「/${inv.name}」后面的内容是给这个技能的输入。`;
  if (inv.body === undefined) {
    return `${head}本轮先完整读取 ${inv.path}，再严格按里面的说明执行，其中对输出语言和格式的要求一并照做。`;
  }
  return `${head}本轮严格按下面的技能正文执行，其中对输出语言和格式的要求一并照做（正文里的相对路径相对 SKILL.md 所在目录）：\n${inv.body}`;
}
