/**
 * xAI embedding generation module.
 * Generates vector embeddings for text using the xAI Embeddings API,
 * with automatic batching and exponential-backoff retry logic.
 * @module rag/embedder
 */
import OpenAI from 'openai';
import { config } from '../config/index.js';

/** Maximum number of texts per single xAI embeddings API call. */
const MAX_BATCH_SIZE = 100;

/** Maximum number of retry attempts for transient / rate-limit errors. */
const MAX_RETRIES = 5;

/** Base delay in milliseconds for exponential backoff. */
const BASE_DELAY_MS = 1000;

/** Lazily-initialised xAI client (singleton). */
let xaiClient: OpenAI | null = null;

function getClient(): OpenAI {
  if (!xaiClient) {
    xaiClient = new OpenAI({ apiKey: config.xai.apiKey, baseURL: config.xai.baseURL });
  }
  return xaiClient;
}

/**
 * Generate an embedding vector for a single text string.
 *
 * This is a convenience wrapper around {@link generateEmbeddings} for the
 * common single-input case.
 *
 * @param text - The text to embed.
 * @returns A dense floating-point vector of dimension `config.xai.embeddingDimensions`.
 * @throws {Error} If the API call fails after exhausting retries.
 *
 * @example
 * ```ts
 * const vec = await generateEmbedding('What is photosynthesis?');
 * console.log(vec.length); // 1536
 * ```
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  const [embedding] = await generateEmbeddings([text]);
  if (!embedding) {
    throw new Error('Failed to generate embedding');
  }
  return embedding;
}

/**
 * Generate embedding vectors for an array of texts.
 *
 * Texts are automatically split into batches of {@link MAX_BATCH_SIZE} to
 * comply with xAI API limits. Each batch is retried with exponential
 * backoff on rate-limit (429) and transient server (5xx) errors.
 *
 * @param texts - Array of strings to embed. Must contain at least one element.
 * @returns A 2-D array where `result[i]` is the embedding for `texts[i]`.
 * @throws {Error} If `texts` is empty or the API fails after retries.
 *
 * @example
 * ```ts
 * const embeddings = await generateEmbeddings(['Hello', 'World']);
 * console.log(embeddings.length); // 2
 * ```
 */
export async function generateEmbeddings(
  texts: string[],
): Promise<number[][]> {
  if (!texts || texts.length === 0) {
    throw new Error('generateEmbeddings requires at least one text input.');
  }

  // Sanitise inputs — xAI rejects empty strings
  const sanitised = texts.map((t) => {
    const cleaned = t.replace(/\n/g, ' ').trim();
    return cleaned.length === 0 ? ' ' : cleaned;
  });

  const allEmbeddings: number[][] = [];

  // Process in batches of MAX_BATCH_SIZE
  for (let start = 0; start < sanitised.length; start += MAX_BATCH_SIZE) {
    const batch = sanitised.slice(start, start + MAX_BATCH_SIZE);
    const batchEmbeddings = await embedBatchWithRetry(batch);
    allEmbeddings.push(...batchEmbeddings);
  }

  return allEmbeddings;
}

// ─── Internal helpers ───────────────────────────────────────────────────────────

/**
 * Call the xAI embeddings endpoint for a single batch, retrying on
 * transient errors with exponential backoff.
 */
async function embedBatchWithRetry(batch: string[]): Promise<number[][]> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const client = getClient();

      const response = await client.embeddings.create({
        model: config.xai.embeddingModel,
        input: batch,
        dimensions: config.xai.embeddingDimensions,
      });

      // The API returns embeddings sorted by index — ensure ordering
      const sorted = response.data.sort((a, b) => a.index - b.index);
      return sorted.map((d) => d.embedding);
    } catch (error: unknown) {
      lastError = error;

      if (!isRetryable(error)) {
        throw new Error(
          `xAI embedding request failed (non-retryable): ${errorMessage(error)}`,
        );
      }

      const delayMs = calculateBackoff(attempt, error);
      console.warn(
        `[embedder] Retryable error on attempt ${attempt + 1}/${MAX_RETRIES}. ` +
          `Retrying in ${delayMs}ms… (${errorMessage(error)})`,
      );
      await sleep(delayMs);
    }
  }

  throw new Error(
    `xAI embedding request failed after ${MAX_RETRIES} retries: ${errorMessage(lastError)}`,
  );
}

/**
 * Determine whether an error is retryable (rate-limit or server error).
 */
function isRetryable(error: unknown): boolean {
  if (error instanceof OpenAI.APIError) {
    const status = error.status;
    // 429 = rate limit, 5xx = server errors, 408 = timeout
    return status === 429 || status === 408 || (status !== undefined && status >= 500);
  }
  // Network errors are generally retryable
  if (error instanceof Error && error.message.includes('ECONNRESET')) {
    return true;
  }
  return false;
}

/**
 * Calculate backoff delay.  If the API returned a `Retry-After` header
 * (exposed on 429 errors), honour it; otherwise use exponential backoff
 * with jitter.
 */
function calculateBackoff(attempt: number, error: unknown): number {
  // Check for Retry-After header on rate-limit responses
  if (error instanceof OpenAI.APIError && error.status === 429) {
    const retryAfter = (error.headers as Record<string, string> | undefined)?.['retry-after'];
    if (retryAfter) {
      const seconds = parseFloat(retryAfter);
      if (!isNaN(seconds)) {
        return Math.ceil(seconds * 1000);
      }
    }
  }

  // Exponential backoff: BASE * 2^attempt + jitter
  const exponential = BASE_DELAY_MS * Math.pow(2, attempt);
  const jitter = Math.random() * BASE_DELAY_MS;
  return Math.min(exponential + jitter, 60_000); // cap at 60 s
}

/**
 * Extract a human-readable message from an unknown error.
 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Promise-based sleep.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
