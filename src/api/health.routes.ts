/**
 * Health check API route.
 *
 * GET /health → Returns aggregated health status of all external services.
 *
 * No authentication required. Probes database, Redis, and xAI connectivity
 * with latency measurements to provide operational insight.
 *
 * @module api/health.routes
 */
import { type FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { pool } from '../config/database.js';
import { redis } from '../config/redis.js';
import { config } from '../config/index.js';
import type { ServiceStatus } from '../models/types.js';

// ─── Response Schema ────────────────────────────────────────────────────────────

const ServiceStatusSchema = Type.Object({
  status: Type.Union([Type.Literal('up'), Type.Literal('down')]),
  latencyMs: Type.Optional(Type.Number()),
  error: Type.Optional(Type.String()),
});

const HealthResponseSchema = Type.Object({
  status: Type.Union([
    Type.Literal('healthy'),
    Type.Literal('degraded'),
    Type.Literal('unhealthy'),
  ]),
  timestamp: Type.String(),
  uptime: Type.Number(),
  services: Type.Object({
    database: ServiceStatusSchema,
    redis: ServiceStatusSchema,
    xai: ServiceStatusSchema,
  }),
});

// ─── Route Registration ────────────────────────────────────────────────────────

/**
 * Registers health check routes on the Fastify instance.
 * Should be registered with prefix '/health'.
 */
export default async function healthRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET / — Health check endpoint.
   * No authentication required.
   * Returns the status of all external service dependencies.
   */
  app.get(
    '/',
    {
      schema: {
        response: {
          200: HealthResponseSchema,
          503: HealthResponseSchema,
        },
        tags: ['health'],
        summary: 'Check system health',
      } as any,
    },
    async (_request, reply) => {
      const [database, redisStatus, xai] = await Promise.all([
        checkDatabase(),
        checkRedis(),
        checkXAI(),
      ]);

      const services = { database, redis: redisStatus, xai };
      const statuses = Object.values(services);
      const downCount = statuses.filter((s) => s.status === 'down').length;

      let status: 'healthy' | 'degraded' | 'unhealthy';
      if (downCount === 0) {
        status = 'healthy';
      } else if (downCount < statuses.length) {
        status = 'degraded';
      } else {
        status = 'unhealthy';
      }

      const statusCode = status === 'healthy' ? 200 : 503;

      return reply.status(statusCode).send({
        status,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        services,
      });
    },
  );
}

// ─── Service Health Probes ──────────────────────────────────────────────────────

/**
 * Checks database connectivity by executing a simple query.
 * Measures round-trip latency in milliseconds.
 */
async function checkDatabase(): Promise<ServiceStatus> {
  const start = performance.now();
  try {
    await pool.query('SELECT 1');
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - start),
    };
  } catch (error) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : 'Database check failed',
    };
  }
}

/**
 * Checks Redis connectivity by sending a PING command.
 * Measures round-trip latency in milliseconds.
 */
async function checkRedis(): Promise<ServiceStatus> {
  const start = performance.now();
  try {
    const pong = await redis.ping();
    if (pong !== 'PONG') {
      throw new Error(`Unexpected PING response: ${pong}`);
    }
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - start),
    };
  } catch (error) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : 'Redis check failed',
    };
  }
}

/**
 * Checks xAI API connectivity by verifying the API key is configured.
 * Uses a minimal embeddings request to validate credentials.
 */
async function checkXAI(): Promise<ServiceStatus> {
  const start = performance.now();
  try {
    // Dynamically import OpenAI (used for xAI API) to avoid circular dependency issues
    const { default: OpenAI } = await import('openai');
    const xaiClient = new OpenAI({ apiKey: config.xai.apiKey, baseURL: config.xai.baseURL });

    // Minimal embeddings call to verify API key validity
    await xaiClient.embeddings.create({
      model: config.xai.embeddingModel,
      input: 'health check',
      dimensions: config.xai.embeddingDimensions,
    });

    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - start),
    };
  } catch (error) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : 'xAI check failed',
    };
  }
}
