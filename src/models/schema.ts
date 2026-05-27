/**
 * Drizzle ORM schema definitions for PostgreSQL + pgvector.
 * Defines all database tables, indexes, and relations.
 */
import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  real,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

// ─── Custom pgvector column type ────────────────────────────────────────────────

import { customType } from 'drizzle-orm/pg-core';

/**
 * Custom Drizzle column type for pgvector's VECTOR type.
 * Stores embeddings as float arrays and serializes to/from pgvector format.
 */
export const vector = customType<{
  data: number[];
  driverData: string;
  config: { dimensions: number };
}>({
  dataType(config) {
    const dimensions = config?.dimensions ?? 1536;
    return `vector(${dimensions})`;
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    // pgvector returns "[0.1,0.2,...]" format
    return value
      .replace(/\[|\]/g, '')
      .split(',')
      .map(Number);
  },
});

// ─── Tenants Table ──────────────────────────────────────────────────────────────

export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: varchar('name', { length: 255 }).notNull(),
    slug: varchar('slug', { length: 100 }).notNull(),
    settings: jsonb('settings').default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('tenants_slug_idx').on(table.slug),
  ],
);

// ─── Documents Table ────────────────────────────────────────────────────────────

export const documents = pgTable(
  'documents',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    filename: varchar('filename', { length: 500 }).notNull(),
    fileSize: integer('file_size').notNull().default(0),
    mimeType: varchar('mime_type', { length: 100 }).notNull().default('application/pdf'),
    chunkCount: integer('chunk_count').notNull().default(0),
    status: varchar('status', { length: 20 }).notNull().default('processing'),
    metadata: jsonb('metadata').default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('documents_tenant_idx').on(table.tenantId),
    index('documents_status_idx').on(table.status),
  ],
);

// ─── Document Chunks Table (with pgvector embedding) ────────────────────────────

export const documentChunks = pgTable(
  'document_chunks',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    tenantId: uuid('tenant_id').notNull(), // denormalized for fast vector filtering
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    embedding: vector('embedding', { dimensions: 1536 }),
    metadata: jsonb('metadata').default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('chunks_tenant_idx').on(table.tenantId),
    index('chunks_document_idx').on(table.documentId),
    index('chunks_tenant_document_idx').on(table.tenantId, table.documentId),
  ],
);

// ─── Query Logs Table ───────────────────────────────────────────────────────────

export const queryLogs = pgTable(
  'query_logs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    tenantId: uuid('tenant_id').notNull(),
    query: text('query').notNull(),
    answer: text('answer'),
    sources: jsonb('sources'),
    guardrailFlags: jsonb('guardrail_flags').default([]).notNull(),
    confidence: real('confidence'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('query_logs_tenant_idx').on(table.tenantId),
  ],
);

// ─── Relations ──────────────────────────────────────────────────────────────────

export const tenantsRelations = relations(tenants, ({ many }) => ({
  documents: many(documents),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [documents.tenantId],
    references: [tenants.id],
  }),
  chunks: many(documentChunks),
}));

export const documentChunksRelations = relations(documentChunks, ({ one }) => ({
  document: one(documents, {
    fields: [documentChunks.documentId],
    references: [documents.id],
  }),
}));
