/**
 * Query service with Redis caching and RAG pipeline execution.
 *
 * Handles semantic queries against a tenant's document corpus:
 * 1. Check Redis cache for previously computed results
 * 2. Execute the RAG pipeline if cache miss
 * 3. Cache the result for future requests
 * 4. Log the query and result to the database
 *
 * Redis is treated as optional — if it's unavailable, queries are
 * processed normally without caching.
 *
 * @module services/query.service
 */
import crypto from 'node:crypto';
import { db } from '../config/database.js';
import { queryLogs } from '../models/schema.js';
import { redis } from '../config/redis.js';
import { executeQuery } from '../rag/pipeline.js';
import type { GenerationResult } from '../models/types.js';

/** Cache TTL in seconds (5 minutes). */
const CACHE_TTL_SECONDS = 300;

/**
 * Service class for executing cached semantic queries in the multi-tenant RAG system.
 */
export class QueryService {
  /**
   * Execute a semantic query against a tenant's document corpus.
   *
   * Flow:
   * 1. Compute a SHA-256 hash of the query text for cache keying
   * 2. Attempt to retrieve a cached result from Redis
   * 3. On cache miss, execute the RAG pipeline
   * 4. Cache the new result in Redis (best-effort)
   * 5. Log the query and result to the query_logs table
   *
   * @param tenantId - The tenant UUID whose documents to search
   * @param queryText - The natural language query string
   * @param topK - Maximum number of similar chunks to retrieve (optional)
   * @returns The generation result with answer, sources, and confidence
   */
  async query(
    tenantId: string,
    queryText: string,
    topK?: number,
  ): Promise<GenerationResult> {
    const queryHash = QueryService.hashQuery(queryText);
    const cacheKey = `query:${tenantId}:${queryHash}`;

    // ─── 1. Check Redis cache ────────────────────────────────────────────
    const cachedResult = await this.getCachedResult(cacheKey);
    if (cachedResult) {
      // Return cached result — skip logging since it was already logged
      return { ...cachedResult, cached: true };
    }

    // ─── 2. Execute RAG pipeline ─────────────────────────────────────────
    const result = await executeQuery(tenantId, queryText, topK);
    const finalResult: GenerationResult = { ...result, cached: false };

    // ─── 3. Cache the result (best-effort) ───────────────────────────────
    await this.cacheResult(cacheKey, finalResult);

    // ─── 4. Log to query_logs table ──────────────────────────────────────
    await this.logQuery(tenantId, queryText, finalResult);

    return finalResult;
  }

  /**
   * Attempt to retrieve a cached query result from Redis.
   *
   * Gracefully handles Redis being unavailable by returning null
   * (query will proceed without cache).
   *
   * @param cacheKey - The Redis key to look up
   * @returns The cached GenerationResult, or null on miss / error
   */
  private async getCachedResult(cacheKey: string): Promise<GenerationResult | null> {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as GenerationResult;
      }
      return null;
    } catch {
      // Redis unavailable — proceed without cache
      return null;
    }
  }

  /**
   * Cache a query result in Redis with the configured TTL.
   *
   * Silently ignores errors (Redis is optional for system operation).
   *
   * @param cacheKey - The Redis key to store under
   * @param result - The GenerationResult to cache
   */
  private async cacheResult(cacheKey: string, result: GenerationResult): Promise<void> {
    try {
      await redis.set(cacheKey, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
    } catch {
      // Redis unavailable — skip caching silently
    }
  }

  /**
   * Log a query and its result to the query_logs table.
   *
   * @param tenantId - The tenant UUID
   * @param queryText - The original query text
   * @param result - The generation result to log
   */
  private async logQuery(
    tenantId: string,
    queryText: string,
    result: GenerationResult,
  ): Promise<void> {
    try {
      await db.insert(queryLogs).values({
        tenantId,
        query: queryText,
        answer: result.answer,
        sources: result.sources,
        guardrailFlags: result.guardrailFlags,
        confidence: result.confidence,
      });
    } catch (error) {
      // Log failures should not break the query flow
      console.error('Failed to log query:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Compute a SHA-256 hash of the query text for use as a cache key component.
   *
   * @param queryText - The raw query string
   * @returns The hex-encoded SHA-256 hash
   */
  static hashQuery(queryText: string): string {
    return crypto.createHash('sha256').update(queryText).digest('hex');
  }
}

/**
 * Singleton instance of QueryService.
 */
export const queryService = new QueryService();
