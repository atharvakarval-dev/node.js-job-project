/**
 * Knowledge base query API routes.
 *
 * POST /tenant/:tenantId/query → Query the tenant's knowledge base
 *
 * Supports two response modes:
 * - **JSON** (default): Returns a single JSON object with the answer and sources.
 * - **SSE streaming**: Triggered by `Accept: text/event-stream` header or `stream: true`
 *   in the request body. Sends results as Server-Sent Events.
 *
 * @module api/query.routes
 */
import { type FastifyInstance, type FastifyReply } from 'fastify';
import { Type, type Static } from '@sinclair/typebox';
import { QueryService } from '../services/query.service.js';
import { validateTenantAccess } from '../middleware/tenant-context.js';

// ─── Module-level service instance ──────────────────────────────────────────────

const queryService = new QueryService();

// ─── Request/Response Schemas ───────────────────────────────────────────────────

const QueryParamsSchema = Type.Object({
  tenantId: Type.String({ format: 'uuid' }),
});

type QueryParams = Static<typeof QueryParamsSchema>;

const QueryBodySchema = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 2000 }),
  topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, default: 5 })),
  stream: Type.Optional(Type.Boolean({ default: false })),
});

type QueryBody = Static<typeof QueryBodySchema>;

const SourceDocumentSchema = Type.Object({
  documentId: Type.String(),
  chunkId: Type.String(),
  content: Type.String(),
  similarity: Type.Number(),
});

const QueryResponseSchema = Type.Object({
  answer: Type.String(),
  sources: Type.Array(SourceDocumentSchema),
  confidence: Type.Number(),
  guardrailFlags: Type.Array(
    Type.Object({
      type: Type.String(),
      action: Type.String(),
      message: Type.String(),
      details: Type.Optional(Type.String()),
    }),
  ),
  cached: Type.Boolean(),
});

// ─── Route Registration ────────────────────────────────────────────────────────

/**
 * Registers knowledge base query routes on the Fastify instance.
 * Should be registered with prefix '/tenant/:tenantId/query'.
 */
export default async function queryRoutes(app: FastifyInstance): Promise<void> {
  /**
   * POST / — Query the tenant's knowledge base.
   * Requires JWT authentication and tenant access validation.
   *
   * Supports SSE streaming when the client sends `Accept: text/event-stream`
   * or sets `stream: true` in the request body.
   */
  app.post<{ Params: QueryParams; Body: QueryBody }>(
    '/',
    {
      onRequest: [app.authenticate],
      preHandler: [validateTenantAccess],
      schema: {
        params: QueryParamsSchema,
        body: QueryBodySchema,
        response: {
          200: QueryResponseSchema,
        },
        tags: ['query'],
        summary: 'Query the knowledge base',
      } as any,
    },
    async (request, reply) => {
      const { tenantId } = request.params;
      const { query, topK, stream } = request.body;
      const acceptHeader = request.headers.accept ?? '';
      const useStreaming = stream === true || acceptHeader.includes('text/event-stream');

      if (useStreaming) {
        return handleSSEStream(reply, tenantId, query, topK);
      }

      const result = await queryService.query(tenantId, query, topK);

      return reply.send({
        answer: result.answer,
        sources: result.sources,
        confidence: result.confidence,
        guardrailFlags: result.guardrailFlags,
        cached: result.cached,
      });
    },
  );
}

// ─── SSE Streaming Helper ──────────────────────────────────────────────────────

/**
 * Handles Server-Sent Event streaming for query responses.
 * Sends the result as a series of SSE events: data chunks, sources, and a done signal.
 */
async function handleSSEStream(
  reply: FastifyReply,
  tenantId: string,
  query: string,
  topK?: number,
): Promise<void> {
  // Set SSE response headers
  void reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  /**
   * Sends a single SSE event to the client.
   */
  const sendEvent = (event: string, data: unknown): void => {
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    // Send an initial event to confirm the connection
    sendEvent('connected', { message: 'SSE stream established' });

    const result = await queryService.query(tenantId, query, topK);

    // Stream the answer in chunks to simulate progressive delivery
    const chunkSize = 100;
    for (let i = 0; i < result.answer.length; i += chunkSize) {
      const chunk = result.answer.slice(i, i + chunkSize);
      sendEvent('chunk', { content: chunk, index: Math.floor(i / chunkSize) });
    }

    // Send sources as a single event
    sendEvent('sources', { sources: result.sources });

    // Send metadata
    sendEvent('metadata', {
      confidence: result.confidence,
      guardrailFlags: result.guardrailFlags,
      cached: result.cached,
    });

    // Signal completion
    sendEvent('done', { message: 'Stream complete' });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
    sendEvent('error', { message: errorMessage });
  } finally {
    reply.raw.end();
  }
}
