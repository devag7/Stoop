import type {
  AiCompletion,
  AiCompletionRequest,
  AiContent,
  AiCredential,
  AiEmbeddingRequest,
  AiEmbeddingResult,
  AiProviderClient,
} from '@sprintwire/api';

import { type Fetch, baseUrlFrom, callProvider } from './http.js';

/**
 * Google's Generative Language API.
 *
 * Its own shape, and the one that translates least comfortably: turns are
 * `contents` with roles `user` and `model`, tool calls are `functionCall`
 * parts, and results go back as `functionResponse` parts in a `user` turn. The
 * mapping is mechanical but none of the names line up, which is why it is a
 * separate adapter rather than a variant of the OpenAI one.
 *
 * Two details that are easy to get wrong and silent when wrong:
 *
 * Google has no tool-call id. A `functionResponse` is matched to its call by
 * function *name*, so two calls to the same tool in one turn cannot be told
 * apart on the way back. The tool loop must not issue parallel calls to one
 * tool against this provider, and the adapter keeps our ids only so the rest of
 * the system does not have to know that.
 *
 * The API key goes in a header. Passed as a query parameter — which its own
 * docs still show — it lands in every access log between here and Google.
 */

/**
 * Keywords the Gemini `functionDeclarations` schema rejects.
 *
 * The tRPC router emits standard JSON Schema from Zod, which may include
 * keywords that OpenAPI-style function schemas (which Gemini uses) do not
 * recognise. Sending them triggers an HTTP 400 with "Unknown name". Stripping
 * them recursively is cheaper than maintaining a second schema derivation path.
 */
const UNSUPPORTED_KEYWORDS = new Set([
  'additionalProperties',
  'propertyNames',
  '$schema',
  'patternProperties',
  'unevaluatedProperties',
  'if',
  'then',
  'else',
  'allOf',
  'oneOf',
  'not',
  'dependentRequired',
  'dependentSchemas',
  '$id',
  '$ref',
  '$defs',
  'definitions',
  'examples',
  'default',
  'const',
  'contentEncoding',
  'contentMediaType',
]);

function sanitizeSchema(schema: unknown): unknown {
  if (schema === null || schema === undefined) return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeSchema);
  if (typeof schema !== 'object') return schema;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    out[key] = sanitizeSchema(value);
  }
  return out;
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';

interface GooglePart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
}

interface GoogleResponse {
  candidates?: Array<{ content?: { parts?: GooglePart[] }; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  modelVersion?: string;
}

interface GoogleEmbedResponse {
  embeddings?: Array<{ values: number[] }>;
}

export function createGoogleClient(fetchImpl: Fetch, credential: AiCredential): AiProviderClient {
  const baseUrl = baseUrlFrom(credential.config, DEFAULT_BASE_URL);
  const headers = { 'x-goog-api-key': credential.key };

  return {
    async complete(request: AiCompletionRequest): Promise<AiCompletion> {
      const body: Record<string, unknown> = {
        contents: request.messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: message.content.map(toPart),
        })),
        generationConfig: {
          maxOutputTokens: request.maxTokens,
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        },
      };

      if (request.system) body.systemInstruction = { parts: [{ text: request.system }] };
      if (request.tools?.length) {
        body.tools = [
          {
            functionDeclarations: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: sanitizeSchema(tool.inputSchema),
            })),
          },
        ];
      }

      const response = await callProvider<GoogleResponse>({
        fetch: fetchImpl,
        provider: 'Google',
        url: `${baseUrl}/v1beta/models/${request.model}:generateContent`,
        headers,
        body,
        ...(request.signal ? { signal: request.signal } : {}),
      });

      const candidate = response.candidates?.[0];
      const content: AiContent[] = [];

      for (const part of candidate?.content?.parts ?? []) {
        if (part.functionCall) {
          content.push({
            type: 'tool_use',
            // Synthesised, because Google issues none. The loop needs something
            // to key a result by, and the name is all it can be matched on.
            id: `google:${part.functionCall.name}`,
            name: part.functionCall.name,
            input: part.functionCall.args ?? {},
          });
        } else if (part.text) {
          content.push({ type: 'text', text: part.text });
        }
      }

      return {
        content,
        stopReason: stopReasonOf(candidate?.finishReason ?? null, content),
        usage: {
          inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
        },
        model: response.modelVersion ?? request.model,
      };
    },

    async embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult> {
      const response = await callProvider<GoogleEmbedResponse>({
        fetch: fetchImpl,
        provider: 'Google',
        url: `${baseUrl}/v1beta/models/${request.model}:batchEmbedContents`,
        headers,
        body: {
          requests: request.input.map((text) => ({
            model: `models/${request.model}`,
            content: { parts: [{ text }] },
          })),
        },
        ...(request.signal ? { signal: request.signal } : {}),
      });

      return {
        vectors: (response.embeddings ?? []).map((embedding) => embedding.values),
        // Google does not report embedding token usage. Zero rather than an
        // estimate — a spend cap built on a guess is worse than one that knows
        // it is missing a number.
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}

function toPart(block: AiContent): Record<string, unknown> {
  if (block.type === 'tool_use') {
    return { functionCall: { name: block.name, args: block.input } };
  }
  if (block.type === 'tool_result') {
    return {
      functionResponse: {
        // Matched by name, since there is no id to match on. The tool loop's
        // constraint against parallel calls to one tool comes from here.
        name: block.toolUseId.replace(/^google:/, ''),
        response: { content: block.content, ...(block.isError ? { error: true } : {}) },
      },
    };
  }
  return { text: block.text };
}

/**
 * Google reports `STOP` for a turn that ends in a function call, so the reason
 * alone cannot distinguish "finished" from "waiting for tools". Reading the
 * parts is the only way, and getting it wrong turns the tool loop into a
 * single-shot call that silently drops every tool the model asked for.
 */
function stopReasonOf(reason: string | null, content: AiContent[]): AiCompletion['stopReason'] {
  if (content.some((block) => block.type === 'tool_use')) return 'tool_use';
  switch (reason) {
    case 'STOP':
      return 'end';
    case 'MAX_TOKENS':
      return 'max_tokens';
    default:
      return 'other';
  }
}
