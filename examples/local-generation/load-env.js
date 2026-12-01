// Node-only preload for the opt-in example CLIs. Never import this file into browser code.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

try {
  const file = parseEnv(readFileSync(new URL('../../.env.local', import.meta.url), 'utf8'));
  for (const key of ['ACTOR_WEB_LOCAL_BASE_URL', 'ACTOR_WEB_LOCAL_MODEL']) {
    if (process.env[key] === undefined && file[key] !== undefined) process.env[key] = file[key];
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
