import type {
  AiCompletion,
  AiCompletionRequest,
  AiContent,
  AiCredential,
  AiEmbeddingRequest,
  AiEmbeddingResult,
  AiMessage,
  AiProviderClient,
} from '@sprintwire/api';

import { type Fetch, baseUrlFrom, callProvider } from './http.js';

/**
 * OpenAI's Chat Completions shape, and everything that speaks it.
 *
 * Four of the six providers in `ai_provider` are this API at a different
 * address: OpenAI itself, OpenRouter, Azure OpenAI, and Ollama, which serves an
 * OpenAI-compatible surface alongside its native one. One adapter rather than
 * four near-identical ones — the differences are the base URL, the auth header,
 * and whether a credential is needed at all, so they are parameters.
 *
 * ## Where the translation is
 *
 * This API represents a turn as a message with an optional `tool_calls` array
 * beside the text, and tool results as messages with `role: "tool"`. The
 * context's shape is Anthropic's, where all three are content blocks in order.
 * Going block-shaped to field-shaped loses nothing; the reverse would lose the
 * ordering between text and tool calls in one turn, which is why the context
 * is not shaped like this one.
 */

export interface OpenAiCompatibleOptions {
  /** What errors call it. Reaches the user, so it is the product's name. */
  provider: string;
  defaultBaseUrl: string;
  /** Ollama accepts any bearer, including none. */
  requiresKey: boolean;
  /** Azure puts the key in its own header and the deployment in the path. */
  authHeader?: (key: string) => Record<string, string>;
}

interface ChatResponse {
  model: string;
  choices: Array<{
    message: {
      content: string | null;
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
    };
    finish_reason: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface EmbeddingResponse {
  data: Array<{ embedding: number[]; index: number }>;
  usage?: { prompt_tokens?: number };
}

export function createOpenAiCompatibleClient(
  fetchImpl: Fetch,
  credential: AiCredential,
  options: OpenAiCompatibleOptions,
): AiProviderClient {
  const baseUrl = baseUrlFrom(credential.config, options.defaultBaseUrl);
  const headers = options.authHeader
    ? options.authHeader(credential.key)
    : options.requiresKey || credential.key
      ? { authorization: `Bearer ${credential.key}` }
      : {};

  return {
    async complete(request: AiCompletionRequest): Promise<AiCompletion> {
      const messages: Record<string, unknown>[] = [];
      if (request.system) messages.push({ role: 'system', content: request.system });
      for (const message of request.messages) messages.push(...toChatMessages(message));

      const body: Record<string, unknown> = {
        model: request.model,
        messages,
        max_tokens: request.maxTokens,
      };
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.tools?.length) {
        body.tools = request.tools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        }));
      }

      const response = await callProvider<ChatResponse>({
        fetch: fetchImpl,
        provider: options.provider,
        url: `${baseUrl}/v1/chat/completions`,
        headers,
        body,
        ...(request.signal ? { signal: request.signal } : {}),
      });

      const choice = response.choices[0];
      const content: AiContent[] = [];

      if (choice?.message.content) content.push({ type: 'text', text: choice.message.content });
      for (const call of choice?.message.tool_calls ?? []) {
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.function.name,
          // Arguments arrive as a JSON *string*, and a model can emit one that
          // does not parse. Treated as empty rather than thrown: the procedure's
          // Zod schema then rejects it with field errors the model can act on,
          // where a parse error here would abort the whole turn.
          input: parseArguments(call.function.arguments),
        });
      }

      return {
        content,
        stopReason: stopReasonOf(choice?.finish_reason ?? null),
        usage: {
          inputTokens: response.usage?.prompt_tokens ?? 0,
          outputTokens: response.usage?.completion_tokens ?? 0,
        },
        model: response.model,
      };
    },

    async embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult> {
      const response = await callProvider<EmbeddingResponse>({
        fetch: fetchImpl,
        provider: options.provider,
        url: `${baseUrl}/v1/embeddings`,
        headers,
        body: { model: request.model, input: request.input },
        ...(request.signal ? { signal: request.signal } : {}),
      });

      // Sorted by index, not trusted to arrive in order. The caller pairs each
      // vector with the row it came from, so a silent reordering would attach
      // every embedding to the wrong document.
      const vectors = [...response.data]
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding);

      return {
        vectors,
        usage: { inputTokens: response.usage?.prompt_tokens ?? 0, outputTokens: 0 },
      };
    },
  };
}

/**
 * One of our messages as one or more of theirs.
 *
 * A turn carrying tool results becomes one `role: "tool"` message per result,
 * because this API has no way to put two results in one message.
 */
function toChatMessages(message: AiMessage): Record<string, unknown>[] {
  const results = message.content.filter((block) => block.type === 'tool_result');
  if (results.length > 0) {
    return results.map((block) => ({
      role: 'tool',
      tool_call_id: block.toolUseId,
      content: block.content,
    }));
  }

  const text = message.content
    .filter((block): block is Extract<AiContent, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  const toolCalls = message.content
    .filter((block): block is Extract<AiContent, { type: 'tool_use' }> => block.type === 'tool_use')
    .map((block) => ({
      id: block.id,
      type: 'function',
      function: { name: block.name, arguments: JSON.stringify(block.input) },
    }));

  return [
    {
      role: message.role,
      content: text,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    },
  ];
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stopReasonOf(reason: string | null): AiCompletion['stopReason'] {
  switch (reason) {
    case 'stop':
      return 'end';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    default:
      return 'other';
  }
}
