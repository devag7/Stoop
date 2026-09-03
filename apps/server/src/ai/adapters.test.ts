import type { AiCompletionRequest, AiCredential } from '@sprintwire/api';
import { describe, expect, it } from 'vitest';

import { createAiGateway } from './index.js';

/**
 * Provider adapters.
 *
 * Every test here runs against an injected `fetch`, because the two things
 * worth checking about an adapter are the shape of the request it builds and
 * what it makes of the response — and neither is observable from a test that
 * has to reach the internet. A live test would also be the slowest and least
 * reliable thing in the suite while proving less.
 *
 * The translations are where the bugs are. Every one of them fails silently:
 * a system prompt sent as a user message is obeyed and looks fine, a tool call
 * read as a finished turn just means the assistant answered without doing
 * anything, and neither throws.
 */

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function stubFetch(
  response: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  const calls: Captured[] = [];
  const impl = (async (url: string | URL, options: RequestInit = {}) => {
    calls.push({
      url: String(url),
      headers: (options.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(options.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(response), {
      status: init.status ?? 200,
      headers: { 'content-type': 'application/json', ...init.headers },
    });
  }) as unknown as typeof globalThis.fetch;

  return { impl, calls };
}

const KEY = 'sk-secret-do-not-leak-me';
const credential: AiCredential = { key: KEY, config: null };

function request(over: Partial<AiCompletionRequest> = {}): AiCompletionRequest {
  return {
    model: 'test-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'plan the sprint' }] }],
    maxTokens: 1024,
    ...over,
  };
}

const TOOLS = [
  {
    name: 'workItem_update',
    description: 'Update a work item.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  },
];

/* -------------------------------------------------------------------------- */

describe('Anthropic', () => {
  const reply = {
    model: 'claude-x',
    content: [
      { type: 'text', text: 'Doing it.' },
      { type: 'tool_use', id: 'toolu_1', name: 'workItem_update', input: { id: 'abc' } },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 11, output_tokens: 22 },
  };

  function call(over: Partial<AiCompletionRequest> = {}) {
    const { impl, calls } = stubFetch(reply);
    const client = createAiGateway(impl).client('anthropic', credential);
    return { calls, result: client.complete(request(over)) };
  }

  it('sends the system prompt as a parameter, not as a message', async () => {
    // Sent as a message it is silently accepted and treated as the user's
    // words — the model still answers, and the instructions carry a user's
    // authority rather than the system's.
    const { calls, result } = call({ system: 'You are careful.' });
    await result;

    expect(calls[0]?.body.system).toBe('You are careful.');
    expect(JSON.stringify(calls[0]?.body.messages)).not.toContain('You are careful.');
  });

  it('authenticates with the key header and a pinned API version', async () => {
    // An unpinned version changes response shapes underneath a running install.
    const { calls, result } = call();
    await result;
    expect(calls[0]?.headers['x-api-key']).toBe(KEY);
    expect(calls[0]?.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('reads a tool call out of the response', async () => {
    const completion = await call().result;
    expect(completion.stopReason).toBe('tool_use');
    expect(completion.content).toContainEqual({
      type: 'tool_use',
      id: 'toolu_1',
      name: 'workItem_update',
      input: { id: 'abc' },
    });
    expect(completion.usage).toEqual({ inputTokens: 11, outputTokens: 22 });
  });

  it('sends a tool result under the id the model gave', async () => {
    const { calls, result } = call({
      messages: [
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'toolu_1', content: 'done', isError: true }],
        },
      ],
    });
    await result;

    const block = (calls[0]?.body.messages as Array<{ content: Record<string, unknown>[] }>)[0]
      ?.content[0];
    expect(block).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true });
  });

  it('says plainly that it cannot embed, rather than failing at a URL', async () => {
    // A workspace whose only key is Anthropic cannot build the semantic index.
    // Discovering that as a 404 sends whoever hits it looking for a bug here.
    const { impl } = stubFetch({});
    const client = createAiGateway(impl).client('anthropic', credential);
    await expect(client.embed({ model: 'x', input: ['a'] })).rejects.toThrow(
      /does not provide an embeddings API/,
    );
  });
});

/* -------------------------------------------------------------------------- */

describe('the OpenAI-shaped providers', () => {
  const reply = {
    model: 'gpt-x',
    choices: [
      {
        message: {
          content: 'Doing it.',
          tool_calls: [
            { id: 'call_1', function: { name: 'workItem_update', arguments: '{"id":"abc"}' } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 11, completion_tokens: 22 },
  };

  function call(provider: string, over: Partial<AiCompletionRequest> = {}, cred = credential) {
    const { impl, calls } = stubFetch(reply);
    const client = createAiGateway(impl).client(provider, cred);
    return { calls, result: client.complete(request(over)) };
  }

  it('prepends the system prompt, which is where this API keeps it', async () => {
    const { calls, result } = call('openai', { system: 'You are careful.' });
    await result;
    expect((calls[0]?.body.messages as Array<{ role: string }>)[0]).toEqual({
      role: 'system',
      content: 'You are careful.',
    });
  });

  it('wraps tools the way this API expects', async () => {
    const { calls, result } = call('openai', { tools: TOOLS });
    await result;
    expect((calls[0]?.body.tools as unknown[])[0]).toEqual({
      type: 'function',
      function: {
        name: 'workItem_update',
        description: 'Update a work item.',
        parameters: TOOLS[0]?.inputSchema,
      },
    });
  });

  it('reads a tool call, whose arguments arrive as a string', async () => {
    const completion = await call('openai').result;
    expect(completion.stopReason).toBe('tool_use');
    expect(completion.content).toContainEqual({
      type: 'tool_use',
      id: 'call_1',
      name: 'workItem_update',
      input: { id: 'abc' },
    });
  });

  it('does not abort the turn when the model emits arguments that do not parse', async () => {
    // Empty object, so the procedure's own Zod schema rejects it with field
    // errors the model can act on. Throwing here would end the run instead.
    const { impl } = stubFetch({
      model: 'gpt-x',
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: 'call_1', function: { name: 'x', arguments: '{"id":' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
    });
    const completion = await createAiGateway(impl).client('openai', credential).complete(request());

    expect(completion.content[0]).toMatchObject({ type: 'tool_use', input: {} });
  });

  it('splits tool results into one message each, since a message holds one', async () => {
    const { calls, result } = call('openai', {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', toolUseId: 'call_1', content: 'a' },
            { type: 'tool_result', toolUseId: 'call_2', content: 'b' },
          ],
        },
      ],
    });
    await result;

    expect(calls[0]?.body.messages).toEqual([
      { role: 'tool', tool_call_id: 'call_1', content: 'a' },
      { role: 'tool', tool_call_id: 'call_2', content: 'b' },
    ]);
  });

  it('keeps an assistant turn that both spoke and called tools in one message', async () => {
    const { calls, result } = call('openai', {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Doing it.' },
            { type: 'tool_use', id: 'call_1', name: 'workItem_update', input: { id: 'abc' } },
          ],
        },
      ],
    });
    await result;

    const message = (calls[0]?.body.messages as Array<Record<string, unknown>>)[0];
    expect(message?.content).toBe('Doing it.');
    expect(message?.tool_calls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'workItem_update', arguments: '{"id":"abc"}' },
      },
    ]);
  });

  it('puts embeddings back in the order they were asked for', async () => {
    // Paired with rows by position downstream. A silent reordering attaches
    // every vector to the wrong document, and nothing about the result looks
    // wrong until search does.
    const { impl } = stubFetch({
      data: [
        { index: 1, embedding: [0.2] },
        { index: 0, embedding: [0.1] },
      ],
      usage: { prompt_tokens: 4 },
    });
    const result = await createAiGateway(impl)
      .client('openai', credential)
      .embed({ model: 'e', input: ['first', 'second'] });

    expect(result.vectors).toEqual([[0.1], [0.2]]);
  });

  it('sends no credential to Ollama, which is the point of Ollama', async () => {
    const { calls, result } = call('ollama', {}, { key: '', config: null });
    await result;
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(calls[0]?.url).toContain('localhost:11434');
  });

  it('honours a base URL from the key config', async () => {
    // How a self-hoster points at their own Ollama, or an OpenAI-compatible
    // gateway inside their network.
    const { calls, result } = call(
      'ollama',
      {},
      { key: '', config: { baseUrl: 'http://ai.lan:1234/' } },
    );
    await result;
    // The trailing slash is dropped; `${base}//v1/...` 404s on some proxies.
    expect(calls[0]?.url).toBe('http://ai.lan:1234/v1/chat/completions');
  });

  it('uses the header Azure wants, which is not a bearer', async () => {
    const { calls, result } = call(
      'azure_openai',
      {},
      { key: KEY, config: { baseUrl: 'https://x.openai.azure.com' } },
    );
    await result;
    expect(calls[0]?.headers['api-key']).toBe(KEY);
    expect(calls[0]?.headers.authorization).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */

describe('Google', () => {
  function replyWith(parts: unknown[], finishReason = 'STOP') {
    return {
      candidates: [{ content: { parts }, finishReason }],
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 22 },
      modelVersion: 'gemini-x',
    };
  }

  it('calls a turn by the model "model", not "assistant"', async () => {
    const { impl, calls } = stubFetch(replyWith([{ text: 'ok' }]));
    await createAiGateway(impl)
      .client('google', credential)
      .complete(
        request({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }] }),
      );

    expect((calls[0]?.body.contents as Array<{ role: string }>)[0]?.role).toBe('model');
  });

  it('sends the API key in a header, never in the URL', async () => {
    // Its own docs still show the query-parameter form, which puts a live
    // credential into every access log between here and Google.
    const { impl, calls } = stubFetch(replyWith([{ text: 'ok' }]));
    await createAiGateway(impl).client('google', credential).complete(request());

    expect(calls[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(calls[0]?.url).not.toContain(KEY);
  });

  it('treats a function call as a tool call even though the reason says STOP', async () => {
    // The one that matters most here. Google reports STOP for a turn ending in
    // a function call, so trusting the reason turns the tool loop into a
    // single-shot call that drops every tool the model asked for — and the
    // assistant simply answers without doing anything.
    const { impl } = stubFetch(
      replyWith([{ functionCall: { name: 'workItem_update', args: { id: 'abc' } } }], 'STOP'),
    );
    const completion = await createAiGateway(impl)
      .client('google', credential)
      .complete(request({ tools: TOOLS }));

    expect(completion.stopReason).toBe('tool_use');
    expect(completion.content[0]).toMatchObject({ name: 'workItem_update', input: { id: 'abc' } });
  });

  it('still reports a plain answer as finished', async () => {
    const { impl } = stubFetch(replyWith([{ text: 'All done.' }], 'STOP'));
    const completion = await createAiGateway(impl).client('google', credential).complete(request());
    expect(completion.stopReason).toBe('end');
  });

  it('sends a tool result as a functionResponse matched by name', async () => {
    // Google issues no call id, so a result is matched to its call by function
    // name. The synthesised `google:` prefix is ours and must not go out.
    const { impl, calls } = stubFetch(replyWith([{ text: 'ok' }]));
    await createAiGateway(impl)
      .client('google', credential)
      .complete(
        request({
          messages: [
            {
              role: 'user',
              content: [
                { type: 'tool_result', toolUseId: 'google:workItem_update', content: 'done' },
              ],
            },
          ],
        }),
      );

    const part = (calls[0]?.body.contents as Array<{ parts: Array<Record<string, never>> }>)[0]
      ?.parts[0];
    expect(part).toMatchObject({ functionResponse: { name: 'workItem_update' } });
  });
});

/* -------------------------------------------------------------------------- */

describe('when a provider says no', () => {
  it('reports a rejected credential as something the user can fix', async () => {
    const { impl } = stubFetch({ error: 'invalid x-api-key' }, { status: 401 });
    const client = createAiGateway(impl).client('anthropic', credential);
    await expect(client.complete(request())).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
    });
  });

  it('never puts the credential in the error', async () => {
    // Errors are logged, shown to the user, and handed back to the model. A key
    // that reaches any of the three is a key that has to be rotated.
    const { impl } = stubFetch({ error: 'nope' }, { status: 401 });
    const client = createAiGateway(impl).client('anthropic', credential);

    const failure = await client.complete(request()).catch((error: unknown) => error);
    expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain(KEY);
  });

  it('passes a rate limit through with the provider’s own backoff', async () => {
    // Guessing a curve is worse than repeating what the provider said.
    const { impl } = stubFetch({}, { status: 429, headers: { 'retry-after': '30' } });
    const client = createAiGateway(impl).client('openai', credential);

    await expect(client.complete(request())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfter: 30,
    });
  });

  it('names the host when nothing answered at all', async () => {
    // Ollama not running is the common case, and a self-hoster pointing at the
    // wrong port gets no other clue.
    const impl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof globalThis.fetch;

    const client = createAiGateway(impl).client('ollama', { key: '', config: null });
    await expect(client.complete(request())).rejects.toThrow(/localhost:11434/);
  });

  it('refuses a provider it has no adapter for, rather than doing nothing', async () => {
    const { impl } = stubFetch({});
    expect(() => createAiGateway(impl).client('mystery', credential)).toThrow(
      /does not provide an adapter in this build/,
    );
  });
});
