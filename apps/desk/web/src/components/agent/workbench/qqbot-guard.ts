export const QQBOT_CONFIRM_WORD = 'qqbot';

const QQBOT_ENV_KEY_RE = /^qq_|qqbot/i;
const QQBOT_ENTITY_RE = /qqbot/i;

export function isQqbotGuardConfirmed(input: string, expected = QQBOT_CONFIRM_WORD): boolean {
  if (typeof input !== 'string') return false;
  return input.trim() === expected;
}

export function isQqbotEnvKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  return QQBOT_ENV_KEY_RE.test(trimmed);
}

export function isQqbotEntity(name: string): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return QQBOT_ENTITY_RE.test(trimmed);
}
