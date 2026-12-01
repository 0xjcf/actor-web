export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:8000/v1';
export const DEFAULT_LOCAL_MODEL = 'Inkling-2-Mini-4bit';

// Validate the literal authority before URL normalization (no aliases, userinfo, or dot paths).
const localBase =
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:\/(?:v1(?:\/chat\/completions)?\/?)?)?$/;

export function resolveLocalGeneration(env) {
  const base = env.ACTOR_WEB_LOCAL_BASE_URL ?? DEFAULT_LOCAL_BASE_URL;
  const model = env.ACTOR_WEB_LOCAL_MODEL ?? DEFAULT_LOCAL_MODEL;
  if (
    !localBase.test(base) ||
    /\s/.test(base) ||
    !/^[A-Za-z0-9][A-Za-z0-9./_:@+-]{0,127}$/.test(model) ||
    /\s/.test(model)
  ) {
    throw new Error(
      'Expected a loopback ACTOR_WEB_LOCAL_BASE_URL and a served ACTOR_WEB_LOCAL_MODEL.'
    );
  }
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Error('Invalid local generation URL or port.');
  }
  if (url.hostname === 'localhost') {
    if (url.protocol !== 'http:') throw new Error('Use a loopback IP literal for HTTPS.');
    url.hostname = '127.0.0.1';
  }
  url.pathname = '/v1/chat/completions';
  return { endpoint: url.href, model };
}
