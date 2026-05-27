/**
 * Document management service.
 *
 * Handles the full document lifecycle: upload (with RAG pipeline processing),
 * listing, and deletion. The upload pipeline extracts text, chunks it,
 * generates embeddings, and stores everything in PostgreSQL with pgvector.
 *
 * @module services/document.service
 */
import { eq, and } from 'drizzle-orm';
import { db } from '../config/database.js';
import { pool } from '../config/database.js';
import { documents } from '../models/schema.js';
import type { Document, DocumentMetadata, Chunk } from '../models/types.js';
import { DocumentStatus, AppError } from '../models/types.js';
import { extractText } from '../rag/extractor.js';
import { chunkText } from '../rag/chunker.js';
import { generateEmbeddings } from '../rag/embedder.js';

/**
 * File upload payload shape (from multipart form parsing).
 */
interface FileUpload {
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

/**
 * Service class for document operations in the multi-tenant RAG system.
 */
export class DocumentService {
  /**
   * Upload and process a document through the RAG pipeline.
   *
   * Pipeline stages:
   * 1. Insert document record with status = processing
   * 2. Extract text from the file buffer
   * 3. Chunk the extracted text
   * 4. Generate embeddings for all chunks
   * 5. Bulk-insert chunks with embeddings into the database
   * 6. Update the document status to ready with chunk count
   *
   * On failure at any stage, the document status is set to 'failed'
   * and the error message is stored in the document metadata.
   *
   * @param tenantId - The tenant UUID that owns this document
   * @param file - The uploaded file payload
   * @returns The document record (status may be 'ready' or 'failed')
   */
  async uploadDocument(tenantId: string, file: FileUpload): Promise<Document> {
    const startTime = Date.now();

    // Step 1: Create the document record in processing state
    const [doc] = await db
      .insert(documents)
      .values({
        tenantId,
        filename: file.filename,
        fileSize: file.buffer.length,
        mimeType: file.mimetype,
        status: DocumentStatus.PROCESSING,
        metadata: {},
      })
      .returning();

    if (!doc) {
      throw AppError.internal('Failed to create document record');
    }

    try {
      // Step 2: Extract text from the file
      const text = await extractText(file.buffer, file.mimetype);

      if (!text || text.trim().length === 0) {
        throw new Error('No text content could be extracted from the file');
      }

      // Step 3: Chunk the extracted text
      const chunks = chunkText(text);

      if (chunks.length === 0) {
        throw new Error('Text chunking produced zero chunks');
      }

      // Step 4: Generate embeddings for all chunk texts
      const chunkTexts = chunks.map((c) => c.content);
      const embeddings = await generateEmbeddings(chunkTexts);

      // Step 5: Bulk-insert chunks with embeddings using raw SQL
      // (Drizzle ORM doesn't handle pgvector type well for inserts)
      await this.bulkInsertChunks(tenantId, doc.id, chunks, embeddings);

      // Step 6: Update document to ready status
      const processingTimeMs = Date.now() - startTime;
      const metadata: DocumentMetadata = {
        wordCount: text.split(/\s+/).length,
        processingTimeMs,
      };

      const [updated] = await db
        .update(documents)
        .set({
          status: DocumentStatus.READY,
          chunkCount: chunks.length,
          metadata,
        })
        .where(eq(documents.id, doc.id))
        .returning();

      return DocumentService.toDocument(updated ?? doc);
    } catch (error) {
      // On failure, mark document as failed with error details
      const errorMessage = error instanceof Error ? error.message : 'Unknown processing error';
      const failedMetadata: DocumentMetadata = {
        error: errorMessage,
        processingTimeMs: Date.now() - startTime,
      };

      await db
        .update(documents)
        .set({
          status: DocumentStatus.FAILED,
          metadata: failedMetadata,
        })
        .where(eq(documents.id, doc.id));

      // Re-fetch the document with its failed status
      const [failedDoc] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, doc.id))
        .limit(1);

      return DocumentService.toDocument(failedDoc ?? doc);
    }
  }

  /**
   * List all documents belonging to a tenant.
   *
   * @param tenantId - The tenant UUID
   * @returns Array of document records ordered by creation date
   */
  async listDocuments(tenantId: string): Promise<Document[]> {
    const rows = await db
      .select()
      .from(documents)
      .where(eq(documents.tenantId, tenantId))
      .orderBy(documents.createdAt);

    return rows.map(DocumentService.toDocument);
  }

  /**
   * Delete a document and its associated chunks.
   *
   * Verifies that the document belongs to the specified tenant before deletion.
   * Chunks are cascade-deleted via the foreign key constraint.
   *
   * @param tenantId - The tenant UUID (for ownership verification)
   * @param documentId - The document UUID to delete
   * @throws {AppError} 404 if the document is not found or doesn't belong to the tenant
   */
  async deleteDocument(tenantId: string, documentId: string): Promise<void> {
    // Verify ownership before deletion
    const [existing] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)))
      .limit(1);

    if (!existing) {
      throw AppError.notFound('Document');
    }

    // Delete the document — chunks cascade-delete via FK
    await db
      .delete(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)));
  }

  /**
   * Bulk-insert document chunks with their embeddings using raw SQL.
   *
   * Uses parameterized queries with the connection pool for optimal performance.
   * Pgvector embeddings are formatted as `[0.1,0.2,...]` string literals.
   *
   * @param tenantId - The tenant UUID
   * @param documentId - The parent document UUID
   * @param chunks - The text chunks with metadata
   * @param embeddings - The embedding vectors (parallel array to chunks)
   */
  private async bulkInsertChunks(
    tenantId: string,
    documentId: string,
    chunks: Chunk[],
    embeddings: number[][],
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Build parameterized bulk insert
      const valuesClauses: string[] = [];
      const params: unknown[] = [];
      let paramIndex = 1;

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]!;
        const embedding = embeddings[i];

        // Format embedding as pgvector literal: [0.1, 0.2, ...]
        const embeddingStr = embedding ? `[${embedding.join(',')}]` : null;

        valuesClauses.push(
          `($${paramIndex}, $${paramIndex + 1}, $${paramIndex + 2}, $${paramIndex + 3}, $${paramIndex + 4}, $${paramIndex + 5})`,
        );
        params.push(
          tenantId,
          documentId,
          chunk.content,
          chunk.index,
          embeddingStr,
          JSON.stringify(chunk.metadata),
        );
        paramIndex += 6;
      }

      const query = `
        INSERT INTO document_chunks (tenant_id, document_id, content, chunk_index, embedding, metadata)
        VALUES ${valuesClauses.join(', ')}
      `;

      await client.query(query, params);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Map a raw database row to the typed Document interface.
   *
   * @param row - The raw row from the documents table
   * @returns A fully typed Document object
   */
  private static toDocument(row: typeof documents.$inferSelect): Document {
    return {
      id: row.id,
      tenantId: row.tenantId,
      filename: row.filename,
      fileSize: row.fileSize,
      mimeType: row.mimeType,
      chunkCount: row.chunkCount,
      status: row.status as DocumentStatus,
      metadata: row.metadata as DocumentMetadata,
      createdAt: row.createdAt,
    };
  }
}

/**
 * Singleton instance of DocumentService.
 */
export const documentService = new DocumentService();
