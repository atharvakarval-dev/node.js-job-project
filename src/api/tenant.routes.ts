/**
 * Tenant management API routes.
 *
 * POST /tenant       → Create a new tenant (public, no auth required)
 * GET  /tenant/:id   → Retrieve tenant details (requires JWT authentication)
 *
 * @module api/tenant.routes
 */
import { type FastifyInstance } from 'fastify';
import { Type, type Static } from '@sinclair/typebox';
import { TenantService } from '../services/tenant.service.js';

// ─── Module-level service instance ──────────────────────────────────────────────

const tenantService = new TenantService();

// ─── Request/Response Schemas ───────────────────────────────────────────────────

const CreateTenantBodySchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 255 }),
  slug: Type.Optional(
    Type.String({ minLength: 1, maxLength: 100, pattern: '^[a-z0-9-]+$' }),
  ),
});

type CreateTenantBody = Static<typeof CreateTenantBodySchema>;

const TenantParamsSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

type TenantParams = Static<typeof TenantParamsSchema>;

const TenantResponseSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  slug: Type.String(),
  settings: Type.Object({}),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

const CreateTenantResponseSchema = Type.Object({
  tenant: TenantResponseSchema,
  token: Type.String(),
});

// ─── Route Registration ────────────────────────────────────────────────────────

/**
 * Registers tenant management routes on the Fastify instance.
 * Should be registered with prefix '/tenant'.
 */
export default async function tenantRoutes(app: FastifyInstance): Promise<void> {
  /**
   * POST / — Create a new tenant.
   * Public endpoint (no authentication required).
   * Returns the created tenant and a JWT token for subsequent requests.
   */
  app.post<{ Body: CreateTenantBody }>(
    '/',
    {
      schema: {
        body: CreateTenantBodySchema,
        response: {
          201: CreateTenantResponseSchema,
        },
        tags: ['tenant'],
        summary: 'Create a new tenant',
      } as any,
    },
    async (request, reply) => {
      const tenant = await tenantService.createTenant(request.body);
      const token = tenantService.generateToken(tenant, app.jwt.sign);

      return reply.status(201).send({ tenant, token });
    },
  );

  /**
   * GET /:id — Retrieve tenant details.
   * Requires JWT authentication.
   */
  app.get<{ Params: TenantParams }>(
    '/:id',
    {
      onRequest: [app.authenticate],
      schema: {
        params: TenantParamsSchema,
        response: {
          200: TenantResponseSchema,
        },
        tags: ['tenant'],
        summary: 'Get tenant by ID',
      } as any,
    },
    async (request, reply) => {
      const tenant = await tenantService.getTenantById(request.params.id);

      if (!tenant) {
        return reply.status(404).send({
          statusCode: 404,
          error: 'Not Found',
          message: `Tenant with id '${request.params.id}' not found`,
        });
      }

      return reply.send(tenant);
    },
  );
}
