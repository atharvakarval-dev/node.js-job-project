/**
 * PostgreSQL + pgvector database connection and Drizzle ORM setup.
 * Manages connection pool, pgvector extension, and schema initialization.
 */
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config } from './index.js';
import * as schema from '../models/schema.js';

const { Pool } = pg;

/** PostgreSQL connection pool */
export const pool = new Pool({
  connectionString: config.database.url,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

/** Drizzle ORM instance with typed schema */
export const db = drizzle(pool, { schema });

/** Database type export for use across the application */
export type Database = typeof db;

/**
 * Initialize the database:
 * 1. Enable pgvector extension
 * 2. Create tables if they don't exist
 * 3. Create HNSW index for vector search
 */
export async function initializeDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    // Enable pgvector extension
    await client.query('CREATE EXTENSION IF NOT EXISTS vector');

    // Create tables
    await client.query(`
      CREATE TABLE IF NOT EXISTS tenants (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(255) NOT NULL,
        slug VARCHAR(100) NOT NULL,
        settings JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug_idx ON tenants(slug);

      CREATE TABLE IF NOT EXISTS documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        filename VARCHAR(500) NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        mime_type VARCHAR(100) NOT NULL DEFAULT 'application/pdf',
        chunk_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'processing',
        metadata JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS documents_tenant_idx ON documents(tenant_id);
      CREATE INDEX IF NOT EXISTS documents_status_idx ON documents(status);

      CREATE TABLE IF NOT EXISTS document_chunks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        embedding vector(1536),
        metadata JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS chunks_tenant_idx ON document_chunks(tenant_id);
      CREATE INDEX IF NOT EXISTS chunks_document_idx ON document_chunks(document_id);
      CREATE INDEX IF NOT EXISTS chunks_tenant_document_idx ON document_chunks(tenant_id, document_id);

      CREATE TABLE IF NOT EXISTS query_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        query TEXT NOT NULL,
        answer TEXT,
        sources JSONB,
        guardrail_flags JSONB NOT NULL DEFAULT '[]',
        confidence REAL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS query_logs_tenant_idx ON query_logs(tenant_id);
    `);

    // Create HNSW vector index (idempotent)
    await client.query(`
      CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw_idx
      ON document_chunks
      USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
    `);

    console.log('✅ Database initialized successfully');
  } finally {
    client.release();
  }
}

/**
 * Close the database connection pool gracefully.
 */
export async function closeDatabasePool(): Promise<void> {
  await pool.end();
}
