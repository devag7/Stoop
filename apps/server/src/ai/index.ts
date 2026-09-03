import type { AiCredential, AiGateway, AiProviderClient } from '@sprintwire/api';
import { errors } from '@sprintwire/shared';

import { createAnthropicClient } from './anthropic.js';
import { createGoogleClient } from './google.js';
import type { Fetch } from './http.js';
import { createOpenAiCompatibleClient } from './openai-compatible.js';

/**
 * The provider gateway.
 *
 * Six providers, three adapters. Four of the six are the OpenAI Chat
 * Completions API at a different address with a different auth header, so they
 * are one adapter with parameters rather than four files that drift apart.
 *
 * The credential is passed per call and never held. A gateway that cached
 * clients by provider would keep a revoked key alive until the process
 * restarted, and revoking is the one control an operator has when a credential
 * leaks.
 */

export function createAiGateway(fetchImpl: Fetch = globalThis.fetch): AiGateway {
  return {
    client(provider: string, credential: AiCredential): AiProviderClient {
      switch (provider) {
        case 'anthropic':
          return createAnthropicClient(fetchImpl, credential);

        case 'google':
          return createGoogleClient(fetchImpl, credential);

        case 'openai':
          return createOpenAiCompatibleClient(fetchImpl, credential, {
            provider: 'OpenAI',
            defaultBaseUrl: 'https://api.openai.com',
            requiresKey: true,
          });

        case 'openrouter':
          return createOpenAiCompatibleClient(fetchImpl, credential, {
            provider: 'OpenRouter',
            defaultBaseUrl: 'https://openrouter.ai/api',
            requiresKey: true,
          });

        case 'azure_openai':
          return createOpenAiCompatibleClient(fetchImpl, credential, {
            provider: 'Azure OpenAI',
            // No usable default: an Azure endpoint is per-resource, so the URL
            // is part of the credential and a fallback would only produce a
            // confusing DNS failure instead of "you have not set a base URL".
            defaultBaseUrl: '',
            requiresKey: true,
            // Azure does not use bearer auth.
            authHeader: (key) => ({ 'api-key': key }),
          });

        case 'ollama':
          return createOpenAiCompatibleClient(fetchImpl, credential, {
            provider: 'Ollama',
            defaultBaseUrl: 'http://localhost:11434',
            // The whole point of the local option: no account, no credential.
            requiresKey: false,
          });

        default:
          // Reachable only by adding a value to `ai_provider` and not here.
          // Loud, because the alternative is a workspace whose configured
          // provider silently does nothing.
          throw errors.aiUnsupported(
            provider,
            'an adapter in this build',
            'This is a bug: a value was added to the ai_provider enum without one here.',
          );
      }
    },
  };
}

export type { Fetch } from './http.js';
