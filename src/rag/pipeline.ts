/**
 * RAG pipeline orchestrator.
 * Wires together guardrails, embedding, retrieval, and generation into
 * a single `executeQuery` call (or its streaming variant).
 * @module rag/pipeline
 */
import { config } from '../config/index.js';
import { generateEmbedding } from './embedder.js';
import { retrieve } from './retriever.js';
import { generate, generateStream } from './generator.js';
import {
  runPreQueryGuardrails,
  runPostRetrievalGuardrails,
  FALLBACK_RESPONSES,
} from './guardrails.js';
import {
  GuardrailType,
  type GenerationResult,
  type SourceDocument,
  type GuardrailFlag,
} from '../models/types.js';

/**
 * Execute the full RAG pipeline for a user query.
 *
 * Pipeline stages:
 * 1. **Pre-query guardrails** — prompt-injection detection & input validation.
 * 2. **Embed** - convert the query to a vector via xAI.
 * 3. **Retrieve** — fetch the top-K most similar chunks from pgvector.
 * 4. **Post-retrieval guardrails** — cross-tenant & confidence checks.
 * 5. **Generate** — produce a grounded answer via the LLM.
 * 6. **Assemble** — combine answer, sources, confidence, and flags.
 *
 * @param tenantId - UUID of the tenant executing the query.
 * @param query    - The user's natural-language question.
 * @param topK     - Maximum number of chunks to retrieve (default: `config.rag.topK`).
 * @returns A complete {@link GenerationResult}.
 *
 * @example
 * ```ts
 * const result = await executeQuery('tenant-uuid', 'What is RAG?');
 * console.log(result.answer, result.confidence);
 * ```
 */
export async function executeQuery(
  tenantId: string,
  query: string,
  topK: number = config.rag.topK,
): Promise<GenerationResult> {
  const allFlags: GuardrailFlag[] = [];

  // ── 1. Pre-query guardrails ──────────────────────────────────────────────────
  const preResult = runPreQueryGuardrails(query);
  allFlags.push(...preResult.flags);

  if (!preResult.passed) {
    return buildBlockedResult(
      preResult.fallbackResponse ??
        FALLBACK_RESPONSES[GuardrailType.PROMPT_INJECTION],
      allFlags,
    );
  }

  // Use sanitised input if available
  const sanitisedQuery = preResult.sanitizedInput ?? query;

  // ── 2. Embed the query ───────────────────────────────────────────────────────
  let queryEmbedding: number[];
  try {
    queryEmbedding = await generateEmbedding(sanitisedQuery);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Pipeline failed at embedding stage: ${msg}`);
  }

  // ── 3. Retrieve similar chunks ───────────────────────────────────────────────
  const chunks = await retrieve(
    tenantId,
    queryEmbedding,
    topK,
    config.rag.similarityThreshold,
  );

  // ── 4. Post-retrieval guardrails ─────────────────────────────────────────────
  const postResult = runPostRetrievalGuardrails(
    chunks,
    tenantId,
    config.rag.similarityThreshold,
  );
  allFlags.push(...postResult.flags);

  if (!postResult.passed) {
    return buildBlockedResult(
      postResult.fallbackResponse ??
        FALLBACK_RESPONSES[GuardrailType.CROSS_TENANT],
      allFlags,
    );
  }

  // ── 5. Generate answer ───────────────────────────────────────────────────────
  const { answer, confidence } = await generate(
    sanitisedQuery,
    chunks,
    tenantId,
  );

  // ── 6. Build sources ─────────────────────────────────────────────────────────
  const sources: SourceDocument[] = chunks.map((chunk) => ({
    documentId: chunk.documentId,
    chunkId: chunk.id,
    content: chunk.content,
    similarity: chunk.similarity,
  }));

  return {
    answer,
    sources,
    confidence,
    guardrailFlags: allFlags,
    cached: false,
  };
}

/**
 * Execute the RAG pipeline with streaming LLM output.
 *
 * Identical to {@link executeQuery} through the retrieval stage, but
 * yields answer tokens as they arrive from the LLM instead of waiting
 * for the full response.
 *
 * **Note:** Because this is a generator, guardrail-blocked results are
 * emitted as a single yielded string (the fallback response) so the
 * caller can still iterate without special-casing.
 *
 * @param tenantId - UUID of the tenant executing the query.
 * @param query    - The user's natural-language question.
 * @param topK     - Maximum number of chunks to retrieve (default: `config.rag.topK`).
 * @yields Individual string tokens from the LLM.
 *
 * @example
 * ```ts
 * for await (const token of executeQueryStream('tenant-uuid', 'Explain RAG')) {
 *   process.stdout.write(token);
 * }
 * ```
 */
export async function* executeQueryStream(
  tenantId: string,
  query: string,
  topK: number = config.rag.topK,
): AsyncGenerator<string> {
  // ── 1. Pre-query guardrails ──────────────────────────────────────────────────
  const preResult = runPreQueryGuardrails(query);

  if (!preResult.passed) {
    yield preResult.fallbackResponse ??
      FALLBACK_RESPONSES[GuardrailType.PROMPT_INJECTION];
    return;
  }

  const sanitisedQuery = preResult.sanitizedInput ?? query;

  // ── 2. Embed ─────────────────────────────────────────────────────────────────
  const queryEmbedding = await generateEmbedding(sanitisedQuery);

  // ── 3. Retrieve ──────────────────────────────────────────────────────────────
  const chunks = await retrieve(
    tenantId,
    queryEmbedding,
    topK,
    config.rag.similarityThreshold,
  );

  // ── 4. Post-retrieval guardrails ─────────────────────────────────────────────
  const postResult = runPostRetrievalGuardrails(
    chunks,
    tenantId,
    config.rag.similarityThreshold,
  );

  if (!postResult.passed) {
    yield postResult.fallbackResponse ??
      FALLBACK_RESPONSES[GuardrailType.CROSS_TENANT];
    return;
  }

  // ── 5. Stream answer ─────────────────────────────────────────────────────────
  yield* generateStream(sanitisedQuery, chunks, tenantId);
}

// ─── Internal helpers ───────────────────────────────────────────────────────────

/**
 * Build a {@link GenerationResult} for a blocked query.
 */
function buildBlockedResult(
  fallback: string,
  flags: GuardrailFlag[],
): GenerationResult {
  return {
    answer: fallback,
    sources: [],
    confidence: 0,
    guardrailFlags: flags,
    cached: false,
  };
}
