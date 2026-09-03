import type {
  AiCompletion,
  AiCompletionRequest,
  AiContent,
  AiCredential,
  AiProviderClient,
} from '@sprintwire/api';
import { errors } from '@sprintwire/shared';

import { type Fetch, baseUrlFrom, callProvider } from './http.js';

/**
 * Anthropic's Messages API.
 *
 * The reference adapter, because the context's own message shape is this one —
 * tool use as content blocks rather than a field beside the text. Everything
 * here is a rename; the OpenAI-shaped adapters are where translation happens.
 *
 * Raw `fetch` rather than the SDK. The wire format is a dozen fields and the
 * SDK is a dependency in the licence gate, a version to track, and a second
 * opinion about retries — and `apps/server` already owns the retry question for
 * storage and Valkey.
 */

const DEFAULT_BASE_URL = 'https://api.anthropic.com';

/** The version header is required, and an unpinned one changes response shapes. */
const API_VERSION = '2023-06-01';

interface AnthropicResponse {
  model: string;
  content: Array<
    { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown }
  >;
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
}

export function createAnthropicClient(
  fetchImpl: Fetch,
  credential: AiCredential,
): AiProviderClient {
  const baseUrl = baseUrlFrom(credential.config, DEFAULT_BASE_URL);

  return {
    async complete(request: AiCompletionRequest): Promise<AiCompletion> {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxTokens,
        messages: request.messages.map((message) => ({
          role: message.role,
          content: message.content.map(toAnthropicBlock),
        })),
      };

      // `system` is a top-level parameter here, not a message with a role. Sent
      // as a message it is silently accepted and treated as the user's words.
      if (request.system) body.system = request.system;
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.tools?.length) {
        body.tools = request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema,
        }));
      }

      const response = await callProvider<AnthropicResponse>({
        fetch: fetchImpl,
        provider: 'Anthropic',
        url: `${baseUrl}/v1/messages`,
        headers: { 'x-api-key': credential.key, 'anthropic-version': API_VERSION },
        body,
        ...(request.signal ? { signal: request.signal } : {}),
      });

      return {
        content: response.content.map(fromAnthropicBlock),
        stopReason: stopReasonOf(response.stop_reason),
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
        model: response.model,
      };
    },

    async embed(): Promise<never> {
      // Anthropic has no embeddings endpoint. Saying so is the point: a
      // workspace whose only key is Anthropic cannot build the semantic index,
      // and finding that out as a 404 from a URL that never existed would send
      // whoever hits it looking for a bug in this file.
      throw errors.aiUnsupported(
        'Anthropic',
        'an embeddings API',
        'Add an OpenAI, Google or Ollama key for semantic search.',
      );
    },
  };
}

function toAnthropicBlock(block: AiContent): Record<string, unknown> {
  if (block.type === 'tool_result') {
    return {
      type: 'tool_result',
      tool_use_id: block.toolUseId,
      content: block.content,
      ...(block.isError ? { is_error: true } : {}),
    };
  }
  return block as unknown as Record<string, unknown>;
}

function fromAnthropicBlock(block: AnthropicResponse['content'][number]): AiContent {
  if (block.type === 'tool_use') {
    return {
      type: 'tool_use',
      id: block.id,
      name: block.name,
      // The model produces this, so it is untrusted and only structurally
      // checked here. The procedure's own Zod schema is what validates it, and
      // a rejection there becomes the retry feedback (§7 rule 1).
      input: (block.input ?? {}) as Record<string, unknown>,
    };
  }
  return { type: 'text', text: block.text };
}

function stopReasonOf(reason: string | null): AiCompletion['stopReason'] {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'end';
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    default:
      return 'other';
  }
}
