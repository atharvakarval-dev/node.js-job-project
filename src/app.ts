/**
 * Fastify application factory.
 *
 * Builds and configures the Fastify instance with all plugins, middleware,
 * route registrations, and error handling. Exported as `buildApp()` for use
 * by the server entry point and integration tests.
 *
 * @module app
 */
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { config } from './config/index.js';
import { authPlugin } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import tenantRoutes from './api/tenant.routes.js';
import documentRoutes from './api/document.routes.js';
import queryRoutes from './api/query.routes.js';
import healthRoutes from './api/health.routes.js';

/**
 * Creates and configures a fully-wired Fastify application instance.
 *
 * Plugin registration order matters:
 * 1. CORS — must be first to handle preflight correctly
 * 2. Multipart — needed before route registration for file uploads
 * 3. JWT — decorates `fastify.jwt` used by auth plugin
 * 4. Rate limit — applied globally before route handlers
 * 5. Auth plugin — decorates `fastify.authenticate` for protected routes
 *
 * @returns Configured Fastify instance ready to listen
 */
export async function buildApp(): Promise<FastifyInstance> {
  const isDev = config.server.nodeEnv === 'development';

  const app = Fastify({
    logger: {
      level: config.server.logLevel,
      ...(isDev
        ? {
            transport: {
              target: 'pino-pretty',
              options: {
                translateTime: 'HH:MM:ss Z',
                ignore: 'pid,hostname',
                colorize: true,
              },
            },
          }
        : {}),
    },
  });

  // ─── Plugin Registration ────────────────────────────────────────────────────

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: config.upload.maxFileSizeBytes,
    },
  });

  await app.register(jwt, {
    secret: config.auth.jwtSecret,
    sign: {
      expiresIn: config.auth.jwtExpiresIn,
    },
  });

  await app.register(rateLimit, {
    max: config.rateLimit.max,
    timeWindow: config.rateLimit.windowMs,
  });

  await app.register(authPlugin);

  // ─── Route Registration ─────────────────────────────────────────────────────

  await app.register(tenantRoutes, { prefix: '/tenant' });
  await app.register(documentRoutes, { prefix: '/tenant/:tenantId/documents' });
  await app.register(queryRoutes, { prefix: '/tenant/:tenantId/query' });
  await app.register(healthRoutes, { prefix: '/health' });

  // Root welcome endpoint
  app.get('/', async () => {
    return {
      name: 'Multi-Tenant RAG (Retrieval-Augmented Generation) API',
      version: '1.0.0',
      status: 'online',
      documentation: 'See README.md for architecture details and usage instructions.',
      endpoints: {
        health: '/health',
        tenants: {
          create: 'POST /tenant',
          get: 'GET /tenant/:id'
        },
        documents: {
          upload: 'POST /tenant/:tenantId/documents',
          list: 'GET /tenant/:tenantId/documents',
          delete: 'DELETE /tenant/:tenantId/documents/:documentId'
        },
        query: {
          ask: 'POST /tenant/:tenantId/query'
        }
      }
    };
  });

  // ─── Global Error Handler ───────────────────────────────────────────────────

  app.setErrorHandler(errorHandler);

  return app;
}
