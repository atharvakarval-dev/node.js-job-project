/**
 * Document management API routes.
 *
 * POST   /tenant/:tenantId/documents             → Upload a document (multipart)
 * GET    /tenant/:tenantId/documents             → List all documents for a tenant
 * DELETE /tenant/:tenantId/documents/:documentId → Delete a specific document
 *
 * All routes require JWT authentication and tenant access validation.
 *
 * @module api/document.routes
 */
import { type FastifyInstance } from 'fastify';
import { Type, type Static } from '@sinclair/typebox';
import { DocumentService } from '../services/document.service.js';
import { validateTenantAccess } from '../middleware/tenant-context.js';
import { AppError } from '../models/types.js';

// ─── Module-level service instance ──────────────────────────────────────────────

const documentService = new DocumentService();

// ─── Request/Response Schemas ───────────────────────────────────────────────────

const TenantIdParamsSchema = Type.Object({
  tenantId: Type.String({ format: 'uuid' }),
});

type TenantIdParams = Static<typeof TenantIdParamsSchema>;

const DocumentIdParamsSchema = Type.Object({
  tenantId: Type.String({ format: 'uuid' }),
  documentId: Type.String({ format: 'uuid' }),
});

type DocumentIdParams = Static<typeof DocumentIdParamsSchema>;

const DocumentResponseSchema = Type.Object({
  id: Type.String(),
  tenantId: Type.String(),
  filename: Type.String(),
  fileSize: Type.Number(),
  mimeType: Type.String(),
  chunkCount: Type.Number(),
  status: Type.String(),
  metadata: Type.Object({}),
  createdAt: Type.String(),
});

const UploadDocumentResponseSchema = Type.Object({
  document: DocumentResponseSchema,
  message: Type.String(),
});

const ListDocumentsResponseSchema = Type.Object({
  documents: Type.Array(DocumentResponseSchema),
  total: Type.Number(),
});

const DeleteDocumentResponseSchema = Type.Object({
  message: Type.String(),
});

// ─── Route Registration ────────────────────────────────────────────────────────

/**
 * Registers document management routes on the Fastify instance.
 * Should be registered with prefix '/tenant/:tenantId/documents'.
 */
export default async function documentRoutes(app: FastifyInstance): Promise<void> {
  /**
   * POST / — Upload a document via multipart form data.
   * Requires JWT authentication and tenant access validation.
   * The file is read into a buffer and passed to DocumentService for processing.
   */
  app.post<{ Params: TenantIdParams }>(
    '/',
    {
      onRequest: [app.authenticate],
      preHandler: [validateTenantAccess],
      schema: {
        params: TenantIdParamsSchema,
        consumes: ['multipart/form-data'],
        response: {
          201: UploadDocumentResponseSchema,
        },
        tags: ['document'],
        summary: 'Upload a document',
      } as any,
    },
    async (request, reply) => {
      const file = await request.file();

      if (!file) {
        throw AppError.badRequest('No file provided in the request');
      }

      const buffer = await file.toBuffer();
      const { tenantId } = request.params;

      const document = await documentService.uploadDocument(tenantId, {
        filename: file.filename,
        mimetype: file.mimetype,
        buffer,
      });

      return reply.status(201).send({
        document,
        message: `Document '${file.filename}' uploaded successfully and queued for processing`,
      });
    },
  );

  /**
   * GET / — List all documents for a tenant.
   * Requires JWT authentication and tenant access validation.
   */
  app.get<{ Params: TenantIdParams }>(
    '/',
    {
      onRequest: [app.authenticate],
      preHandler: [validateTenantAccess],
      schema: {
        params: TenantIdParamsSchema,
        response: {
          200: ListDocumentsResponseSchema,
        },
        tags: ['document'],
        summary: 'List documents for a tenant',
      } as any,
    },
    async (request, reply) => {
      const { tenantId } = request.params;
      const documents = await documentService.listDocuments(tenantId);

      return reply.send({
        documents,
        total: documents.length,
      });
    },
  );

  /**
   * DELETE /:documentId — Delete a specific document.
   * Requires JWT authentication and tenant access validation.
   */
  app.delete<{ Params: DocumentIdParams }>(
    '/:documentId',
    {
      onRequest: [app.authenticate],
      preHandler: [validateTenantAccess],
      schema: {
        params: DocumentIdParamsSchema,
        response: {
          200: DeleteDocumentResponseSchema,
        },
        tags: ['document'],
        summary: 'Delete a document',
      } as any,
    },
    async (request, reply) => {
      const { tenantId, documentId } = request.params;
      await documentService.deleteDocument(tenantId, documentId);

      return reply.send({
        message: `Document '${documentId}' deleted successfully`,
      });
    },
  );
}
