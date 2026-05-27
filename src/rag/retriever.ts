/**
 * Vector similarity retrieval module.
 * Queries pgvector for semantically similar document chunks,
 * strictly scoped to a single tenant.
 * @module rag/retriever
 */
import { pool } from '../config/database.js';
import { config } from '../config/index.js';
import type { RetrievedChunk, ChunkMetadata } from '../models/types.js';

/**
 * Retrieve the most similar document chunks for a given query embedding.
 *
 * Uses pgvector's cosine distance operator (`<=>`) with an HNSW index.
 * Results are **always** filtered by `tenant_id` to enforce multi-tenant
 * data isolation.
 *
 * @param tenantId            - UUID of the tenant whose chunks to search.
 * @param queryEmbedding      - Dense vector representing the user query.
 * @param topK                - Maximum number of chunks to return (default: `config.rag.topK`).
 * @param similarityThreshold - Minimum cosine similarity to include a result
 *                              (default: `config.rag.similarityThreshold`).
 * @returns An array of {@link RetrievedChunk} objects sorted by descending similarity.
 * @throws {Error} If the database query fails.
 *
 * @example
 * ```ts
 * const chunks = await retrieve('tenant-uuid', queryVec, 5, 0.3);
 * chunks.forEach(c => console.log(c.similarity, c.content.slice(0, 80)));
 * ```
 */
export async function retrieve(
  tenantId: string,
  queryEmbedding: number[],
  topK: number = config.rag.topK,
  similarityThreshold: number = config.rag.similarityThreshold,
): Promise<RetrievedChunk[]> {
  if (!tenantId) {
    throw new Error('tenantId is required for retrieval (multi-tenant isolation).');
  }

  if (!queryEmbedding || queryEmbedding.length === 0) {
    throw new Error('queryEmbedding must be a non-empty numeric array.');
  }

  try {
    // Format the embedding as a pgvector-compatible string: [0.1,0.2,...]
    const embeddingStr = `[${queryEmbedding.join(',')}]`;

    const result = await pool.query<{
      id: string;
      document_id: string;
      tenant_id: string;
      content: string;
      metadata: ChunkMetadata;
      similarity: number;
    }>(
      `SELECT
         id,
         document_id,
         tenant_id,
         content,
         metadata,
         1 - (embedding <=> $1::vector) AS similarity
       FROM document_chunks
       WHERE tenant_id = $2
         AND 1 - (embedding <=> $1::vector) > $3
       ORDER BY embedding <=> $1::vector
       LIMIT $4`,
      [embeddingStr, tenantId, similarityThreshold, topK],
    );

    return result.rows.map(mapRowToRetrievedChunk);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : String(error);
    throw new Error(`Vector retrieval failed: ${message}`);
  }
}

// ─── Internal helpers ───────────────────────────────────────────────────────────

/**
 * Map a raw database row to a typed {@link RetrievedChunk}.
 */
function mapRowToRetrievedChunk(row: {
  id: string;
  document_id: string;
  tenant_id: string;
  content: string;
  metadata: ChunkMetadata;
  similarity: number;
}): RetrievedChunk {
  return {
    id: row.id,
    documentId: row.document_id,
    tenantId: row.tenant_id,
    content: row.content,
    similarity: parseFloat(String(row.similarity)),
    metadata: row.metadata ?? {},
  };
}
