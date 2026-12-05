import type {
  ActorAgentLlmProvider,
  ActorAgentLlmRequest,
  ActorAgentLlmResult,
} from '@actor-web/agent';
import { createLlmToolRegistry } from '@actor-web/agent/loop';
import type { ActorToolRegistry } from '@actor-web/runtime';
import {
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_MODEL,
  resolveLocalGeneration,
} from '../local-generation/index.js';

declare const __MESH_LOCAL_PROFILE__: ReturnType<typeof resolveLocalGeneration> | null;

export interface StorageLike {
  getItem(key: string): string | null;
}

export interface MeshPongMlxProviderConfig {
  readonly enabled: boolean;
  readonly endpoint: string;
  readonly model: string;
}

export interface OpenAiChatCompletionResponse {
  readonly choices?: Array<{
    readonly message?: {
      readonly content?: string | null;
    };
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
}

export const MESH_PONG_MLX_ENABLED_KEY = 'actor-web.mesh-pong.mlx.enabled';
export const MESH_PONG_MLX_ENDPOINT_KEY = 'actor-web.mesh-pong.mlx.endpoint';
export const MESH_PONG_MLX_MODEL_KEY = 'actor-web.mesh-pong.mlx.model';
export const DEFAULT_MESH_PONG_MLX_ENDPOINT = DEFAULT_LOCAL_BASE_URL;
export const DEFAULT_MESH_PONG_MLX_MODEL = DEFAULT_LOCAL_MODEL;
export const DEFAULT_MESH_PONG_MLX_TIMEOUT_MS = 20_000;
export const DEFAULT_MESH_PONG_MLX_MAX_TOKENS = 24;

function readStorageValue(storage: StorageLike | undefined, key: string): string | undefined {
  try {
    const value = storage?.getItem(key);
    return value?.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

function readEnvValue(key: string): string | undefined {
  const env = (
    import.meta as ImportMeta & {
      readonly env?: Record<string, string | undefined>;
    }
  ).env;
  const value = env?.[key];
  return value?.trim() ? value.trim() : undefined;
}

function parseEnabled(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

function normalizeEndpoint(endpoint: string): string {
  return endpoint.replace(/\/+$/, '');
}

export function resolveBrowserMlxProviderConfig(storage?: StorageLike): MeshPongMlxProviderConfig {
  const shared =
    typeof __MESH_LOCAL_PROFILE__ === 'undefined'
      ? resolveLocalGeneration({})
      : __MESH_LOCAL_PROFILE__;
  return {
    enabled: parseEnabled(
      readStorageValue(storage, MESH_PONG_MLX_ENABLED_KEY) ??
        readEnvValue('VITE_MESH_PONG_MLX_ENABLED')
    ),
    endpoint: normalizeEndpoint(
      readStorageValue(storage, MESH_PONG_MLX_ENDPOINT_KEY) ??
        readEnvValue('VITE_MESH_PONG_MLX_ENDPOINT') ??
        shared?.endpoint.replace(/\/chat\/completions$/, '') ??
        ''
    ),
    model:
      readStorageValue(storage, MESH_PONG_MLX_MODEL_KEY) ??
      readEnvValue('VITE_MESH_PONG_MLX_MODEL') ??
      shared?.model ??
      '',
  };
}

function unavailableResult(message: string): Extract<ActorAgentLlmResult, { ok: false }> {
  return {
    ok: false,
    error: {
      code: 'LLM_TOOL_UNAVAILABLE',
      message,
    },
  };
}

function providerFailure(
  message: string,
  cause?: unknown
): Extract<ActorAgentLlmResult, { ok: false }> {
  return {
    ok: false,
    error: {
      code: 'LLM_PROVIDER_FAILED',
      message,
      cause,
    },
  };
}

function requestMessages(request: ActorAgentLlmRequest) {
  return [
    ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
    ...request.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  ];
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function createBrowserMlxLlmProvider(
  input: {
    readonly config?: MeshPongMlxProviderConfig;
    readonly fetchImpl?: typeof fetch;
    readonly timeoutMs?: number;
  } = {}
): ActorAgentLlmProvider {
  const config = input.config ?? resolveBrowserMlxProviderConfig();
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_MESH_PONG_MLX_TIMEOUT_MS;

  return async (request, context) => {
    if (!config.enabled) {
      return unavailableResult(
        `Enable local MLX with ${MESH_PONG_MLX_ENABLED_KEY}=true or VITE_MESH_PONG_MLX_ENABLED=true.`
      );
    }
    if (typeof fetchImpl !== 'function') {
      return unavailableResult('Fetch is unavailable in this runtime.');
    }
    let target: ReturnType<typeof resolveLocalGeneration>;
    try {
      target = resolveLocalGeneration({
        ACTOR_WEB_LOCAL_BASE_URL: config.endpoint,
        ACTOR_WEB_LOCAL_MODEL: config.model,
      });
    } catch {
      return unavailableResult('Check the local model ID and loopback endpoint.');
    }

    const abortController = new AbortController();
    let timedOut = false;
    let externallyAborted = false;
    const timeoutId = globalThis.setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, timeoutMs);
    const onExternalAbort = () => {
      externallyAborted = true;
      abortController.abort();
    };
    if (context.signal.aborted) {
      onExternalAbort();
    } else {
      context.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetchImpl(target.endpoint, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: abortController.signal,
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: target.model,
          messages: requestMessages(request),
          temperature: 0,
          max_tokens: DEFAULT_MESH_PONG_MLX_MAX_TOKENS,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });
      globalThis.clearTimeout(timeoutId);

      if (!response.ok) {
        return providerFailure(
          `Local MLX endpoint ${config.endpoint} responded ${response.status} ${response.statusText}.`
        );
      }

      const json = (await response.json()) as OpenAiChatCompletionResponse;
      const content = json.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        return providerFailure('Local MLX endpoint returned no assistant message content.', json);
      }

      return {
        ok: true,
        value: {
          message: {
            role: 'assistant',
            content,
          },
          ...(json.usage
            ? {
                usage: {
                  inputTokens: json.usage.prompt_tokens,
                  outputTokens: json.usage.completion_tokens,
                  totalTokens: json.usage.total_tokens,
                },
              }
            : {}),
        },
      };
    } catch (error) {
      if (isAbortError(error) || timedOut || externallyAborted || abortController.signal.aborted) {
        if (externallyAborted && !timedOut) {
          return providerFailure(
            `Local MLX request was aborted for ${config.endpoint}/chat/completions.`,
            error
          );
        }
        return providerFailure(
          `Local MLX request timed out after ${timeoutMs}ms for ${config.endpoint}/chat/completions.`,
          error
        );
      }
      return providerFailure(
        `Local MLX request failed for ${config.endpoint}/chat/completions.`,
        error
      );
    } finally {
      globalThis.clearTimeout(timeoutId);
      context.signal.removeEventListener('abort', onExternalAbort);
    }
  };
}

export function createBrowserMlxTools(
  input: { readonly storage?: StorageLike; readonly fetchImpl?: typeof fetch } = {}
): ActorToolRegistry {
  return createLlmToolRegistry({
    llm: createBrowserMlxLlmProvider({
      config: resolveBrowserMlxProviderConfig(input.storage),
      fetchImpl: input.fetchImpl,
    }),
  });
}
