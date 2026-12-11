import { join } from 'node:path';
import { claudeNativeSkillDirs, claudeNativeSkillsRoot } from './claude/native-skills';
import type { AgentKind } from './registry';

interface NativeSkills {
  dirs: () => ReadonlySet<string>;
  root: () => string;
}

const NATIVE_SKILLS: Record<AgentKind, NativeSkills | undefined> = {
  claude: { dirs: () => claudeNativeSkillDirs(), root: () => claudeNativeSkillsRoot() },
  // Codex lists no skills of its own.
  codex: undefined,
  // Antigravity CLI skill discovery is managed by the CLI itself.
  agy: undefined,
};

/** Skill directory names the agent CLI lists on its own; undefined when it lists none. */
export function nativeSkillDirsFor(kind: AgentKind): ReadonlySet<string> | undefined {
  return NATIVE_SKILLS[kind]?.dirs();
}

/** The agent CLI's own skills by directory name, with their SKILL.md paths. */
export function nativeSkillFilesFor(kind: AgentKind): Array<{ name: string; path: string }> {
  const native = NATIVE_SKILLS[kind];
  if (!native) return [];
  const root = native.root();
  return [...native.dirs()].map((name) => ({ name, path: join(root, name, 'SKILL.md') }));
}
