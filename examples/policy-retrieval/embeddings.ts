import { z } from 'zod';
import type { Embed } from './retrieval.js';

const EmbeddingResponse = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()).min(1).max(4096),
    })
  ),
});

export function localEmbeddings(
  endpoint: string,
  model: string,
  fetch: typeof globalThis.fetch = globalThis.fetch
): Embed {
  const url = new URL(endpoint);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/v1/embeddings' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Embeddings require a loopback /v1/embeddings URL without credentials.');
  }

  return async (texts, signal) => {
    const response = await fetch(url.href, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: texts }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new Error('Local embeddings request failed.');
    const { data } = EmbeddingResponse.parse(await response.json());
    if (data.length !== texts.length) throw new Error('Incomplete embeddings response.');
    // The server may return rows out of order. Reject missing or duplicate indices.
    return data
      .sort((a, b) => a.index - b.index)
      .map(({ index, embedding }, expected) => {
        if (index !== expected) throw new Error('Unexpected embedding index.');
        return embedding;
      });
  };
}
