/**
 * JWT authentication plugin for Fastify.
 *
 * Decorates the Fastify instance with an `authenticate` method that can be used
 * as a preValidation hook on protected routes. The JWT plugin itself is registered
 * separately in app.ts — this plugin only adds the authentication decorator.
 *
 * @module middleware/auth
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import { AppError } from '../models/types.js';

/**
 * Fastify type augmentation to add the `authenticate` decorator.
 */
declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/**
 * Authentication plugin that adds a JWT verification decorator to the Fastify instance.
 *
 * Usage in route definitions:
 * ```ts
 * fastify.get('/protected', { preValidation: [fastify.authenticate] }, handler);
 * ```
 *
 * @param fastify - The Fastify instance to decorate
 */
async function authPluginHandler(fastify: FastifyInstance): Promise<void> {
  fastify.decorate(
    'authenticate',
    async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
      try {
        await request.jwtVerify();
      } catch (err) {
        throw AppError.unauthorized(
          err instanceof Error ? err.message : 'Invalid or expired token',
        );
      }

      // Ensure the decoded JWT contains a valid tenantId
      if (!request.user?.tenantId) {
        throw AppError.unauthorized('Token payload missing tenantId');
      }
    },
  );
}

/**
 * Wrapped authentication plugin — uses fastify-plugin so the decorator
 * is accessible across all encapsulated scopes.
 */
export const authPlugin = fp(authPluginHandler, {
  name: 'auth-plugin',
  fastify: '5.x',
});
