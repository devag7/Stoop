/**
 * The embedding contract.
 *
 * `embedding` is `vector(1536)` — a fixed column width, chosen in Phase 1 to
 * match `text-embedding-3-small`. That is a constraint on which providers can
 * populate it, and it is worth being blunt about which:
 *
 *   OpenAI / OpenRouter / Azure   text-embedding-3-small   1536   yes
 *   OpenAI                        text-embedding-3-large   3072   only with
 *                                                                 `dimensions`
 *   Google                        text-embedding-004        768   no
 *   Ollama                        nomic-embed-text          768   no
 *   Ollama                        mxbai-embed-large        1024   no
 *   Anthropic                     — no embeddings endpoint         no
 *
 * So a workspace whose only key is Anthropic, Google or stock Ollama cannot
 * build a semantic index. It still has full keyword search: the semantic arm
 * extends `search.query`, it does not replace it (PROJECT.md §11).
 *
 * The alternative designs were considered and not taken. A per-model column
 * means one column per dimensionality, because pgvector fixes the width for the
 * HNSW index. Zero-padding a 768 vector to 1536 preserves cosine similarity
 * exactly — but only against other vectors from the *same* model, so it trades
 * a loud failure for a silent one the first time somebody changes model. This
 * refuses instead, which is a migration away from being wrong if that trade
 * ever looks worth making.
 */

import { EMBEDDING_DIMENSIONS } from '@sprintwire/db';
import { errors } from '@sprintwire/shared';

export { EMBEDDING_DIMENSIONS };

/**
 * What each provider is asked for when nothing is configured.
 *
 * A default rather than a restriction: `ai_keys.config.embeddingModel`
 * overrides it, so a self-hoster running an Ollama model that emits 1536 is not
 * blocked by a table in this file being out of date.
 */
export const DEFAULT_EMBEDDING_MODEL: Record<string, string | null> = {
  openai: 'text-embedding-3-small',
  openrouter: 'text-embedding-3-small',
  azure_openai: 'text-embedding-3-small',
  ollama: null,
  google: null,
  anthropic: null,
};

/**
 * Refuse a vector the column cannot hold.
 *
 * Postgres would refuse it too, with `expected 1536 dimensions, not 768` from
 * inside whichever insert happened to run first. This says which model produced
 * it and what to do, because the answer is "configure a different embedding
 * model", and that is not deducible from the Postgres error.
 */
export function assertEmbeddingWidth(vectors: number[][], model: string): void {
  for (const vector of vectors) {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw errors.aiUnsupported(
        model,
        `embeddings this workspace can store (it returned ${vector.length} dimensions, and the index holds ${EMBEDDING_DIMENSIONS})`,
        'Set config.embeddingModel on the provider key to a model that returns 1536 dimensions, such as text-embedding-3-small.',
      );
    }
  }
}

/**
 * The text a row is embedded from.
 *
 * Title first and repeated nowhere: an embedding is one vector for the whole
 * string, so padding it with the same words twice moves the vector toward them
 * rather than emphasising them. Empty parts are dropped so a row with no
 * description does not embed a trailing blank line.
 */
export function embeddableText(parts: Array<string | null | undefined>): string {
  return (
    parts
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('\n\n')
      // Long enough to carry a work item or a document's opening; past that the
      // vector stops discriminating and the provider charges for it anyway.
      .slice(0, 8_000)
  );
}
