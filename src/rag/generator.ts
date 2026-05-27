/**
 * LLM answer generation module.
 * Constructs a RAG-aware prompt from retrieved context and generates
 * grounded answers via the xAI Chat Completions API.
 * @module rag/generator
 */
import OpenAI from 'openai';
import { config } from '../config/index.js';
import type { RetrievedChunk } from '../models/types.js';

/** Lazily-initialised xAI client (singleton). */
let xaiClient: OpenAI | null = null;

function getClient(): OpenAI {
  if (!xaiClient) {
    xaiClient = new OpenAI({ apiKey: config.xai.apiKey, baseURL: config.xai.baseURL });
  }
  return xaiClient;
}

/** Result shape returned by {@link generate}. */
export interface GenerateResult {
  answer: string;
  confidence: number;
}

/**
 * RAG system prompt.
 * Instructs the LLM to answer **only** from the provided context,
 * cite sources, and indicate when the answer cannot be found.
 */
const SYSTEM_PROMPT = `You are a helpful assistant that answers questions based ONLY on the provided context documents.

RULES — you MUST follow every one of these:
1. Use ONLY the information from the CONTEXT sections below to answer the user's question.
2. If the context does not contain enough information to answer, say: "I don't have enough information in the available documents to answer this question."
3. Do NOT use any prior knowledge, assumptions, or external information.
4. When you reference information, cite the source using [Source N] notation where N corresponds to the context chunk number.
5. Be concise but thorough. Provide a complete answer without unnecessary filler.
6. If the context contains conflicting information, acknowledge the discrepancy and present both perspectives.
7. Maintain a professional, neutral tone.`;

/**
 * Generate a grounded answer from retrieved context chunks.
 *
 * The function:
 * 1. Builds a user message containing numbered context chunks and the query.
 * 2. Calls the xAI Chat Completions API with the RAG system prompt.
 * 3. Computes a simple confidence score derived from the retrieval similarities.
 *
 * @param query    - The user's natural-language question.
 * @param context  - Retrieved document chunks (sorted by relevance).
 * @param tenantId - Tenant UUID (used for logging / auditing; not sent to xAI).
 * @returns An object containing the `answer` text and a `confidence` score (0–1).
 * @throws {Error} If the LLM call fails.
 *
 * @example
 * ```ts
 * const { answer, confidence } = await generate('What is RAG?', chunks, tenantId);
 * ```
 */
export async function generate(
  query: string,
  context: RetrievedChunk[],
  _tenantId: string,
): Promise<GenerateResult> {
  if (!query || query.trim().length === 0) {
    throw new Error('Query must be a non-empty string.');
  }

  const userMessage = buildUserMessage(query, context);
  const confidence = computeConfidence(context);

  // If there is no context at all, return a canned "no info" response
  if (context.length === 0) {
    return {
      answer:
        "I don't have enough information in the available documents to answer this question.",
      confidence: 0,
    };
  }

  try {
    const client = getClient();

    const response = await client.chat.completions.create({
      model: config.xai.llmModel,
      temperature: 0.2,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userMessage },
      ],
    });

    const answer =
      response.choices[0]?.message?.content?.trim() ??
      "I'm sorry, I was unable to generate an answer.";

    return { answer, confidence };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : String(error);
    throw new Error(`LLM generation failed: ${message}`);
  }
}

/**
 * Stream a grounded answer token-by-token as an async generator.
 *
 * Identical prompt construction to {@link generate}, but uses the
 * streaming variant of the Chat Completions API so callers can relay
 * tokens to the client in real time (e.g. via SSE).
 *
 * @param query    - The user's natural-language question.
 * @param context  - Retrieved document chunks.
 * @param tenantId - Tenant UUID (audit only).
 * @yields Individual string tokens as they arrive from the API.
 *
 * @example
 * ```ts
 * for await (const token of generateStream('Explain RAG', chunks, tenantId)) {
 *   process.stdout.write(token);
 * }
 * ```
 */
export async function* generateStream(
  query: string,
  context: RetrievedChunk[],
  _tenantId: string,
): AsyncGenerator<string> {
  if (!query || query.trim().length === 0) {
    throw new Error('Query must be a non-empty string.');
  }

  if (context.length === 0) {
    yield "I don't have enough information in the available documents to answer this question.";
    return;
  }

  const userMessage = buildUserMessage(query, context);

  try {
    const client = getClient();

    const stream = await client.chat.completions.create({
      model: config.xai.llmModel,
      temperature: 0.2,
      max_tokens: 1024,
      stream: true,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userMessage },
      ],
    });

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        yield delta;
      }
    }
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : String(error);
    throw new Error(`LLM streaming generation failed: ${message}`);
  }
}

// ─── Internal helpers ───────────────────────────────────────────────────────────

/**
 * Build the user-facing message that embeds numbered context chunks
 * followed by the user query.
 */
function buildUserMessage(
  query: string,
  context: RetrievedChunk[],
): string {
  if (context.length === 0) {
    return `QUESTION:\n${query}\n\nNo relevant context documents were found.`;
  }

  const contextSections = context
    .map(
      (chunk, i) =>
        `--- CONTEXT [Source ${i + 1}] (Document: ${chunk.documentId}, Similarity: ${chunk.similarity.toFixed(3)}) ---\n${chunk.content}`,
    )
    .join('\n\n');

  return `${contextSections}\n\n--- QUESTION ---\n${query}\n\nProvide a comprehensive answer using ONLY the context above. Cite sources using [Source N] notation.`;
}

/**
 * Compute a simple aggregate confidence score from retrieval similarities.
 *
 * Strategy: weighted average of the top similarities, giving more weight
 * to higher-ranked results.  Returns 0 when context is empty.
 */
function computeConfidence(context: RetrievedChunk[]): number {
  if (context.length === 0) return 0;

  // Weights: rank 1 gets weight N, rank 2 gets N-1, …, rank N gets 1
  let weightedSum = 0;
  let totalWeight = 0;

  for (let i = 0; i < context.length; i++) {
    const chunk = context[i];
    if (!chunk) continue;
    const weight = context.length - i;
    weightedSum += chunk.similarity * weight;
    totalWeight += weight;
  }

  const raw = weightedSum / totalWeight;

  // Clamp to [0, 1]
  return Math.max(0, Math.min(1, raw));
}
