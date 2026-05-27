/**
 * Tenant isolation middleware.
 *
 * Provides a second layer of tenant isolation (the first being SQL-level filtering
 * via tenantId in every query). Ensures the authenticated user's tenantId from the
 * JWT matches the tenantId in the URL path parameter.
 *
 * @module middleware/tenant-context
 */
import type { FastifyRequest, FastifyReply } from 'fastify';
import { AppError } from '../models/types.js';

/**
 * Route params interface for routes that include a tenantId path parameter.
 */
interface TenantParams {
  tenantId: string;
}

/**
 * Fastify preHandler hook that validates tenant access.
 *
 * Compares `request.user.tenantId` (from the decoded JWT) with
 * `request.params.tenantId` (from the URL) and throws a 403 Forbidden
 * error if they do not match.
 *
 * Usage:
 * ```ts
 * fastify.get(
 *   '/tenants/:tenantId/documents',
 *   { preHandler: [validateTenantAccess] },
 *   handler,
 * );
 * ```
 *
 * @param request - The incoming Fastify request (must be authenticated first)
 * @param _reply - The Fastify reply object (unused)
 */
export async function validateTenantAccess(
  request: FastifyRequest<{ Params: TenantParams }>,
  _reply: FastifyReply,
): Promise<void> {
  const jwtTenantId = request.user?.tenantId;
  const paramTenantId = request.params.tenantId;

  if (!jwtTenantId) {
    throw AppError.unauthorized('Authentication required before tenant validation');
  }

  if (!paramTenantId) {
    throw AppError.badRequest('Missing tenantId path parameter');
  }

  if (jwtTenantId !== paramTenantId) {
    request.log.warn(
      { jwtTenantId, paramTenantId },
      'Tenant access violation: JWT tenantId does not match URL tenantId',
    );
    throw AppError.forbidden(
      'Access denied: you do not have permission to access this tenant\'s resources',
    );
  }

  // Attach tenantId to the request for downstream convenience
  request.tenantId = jwtTenantId;
}
