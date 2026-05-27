/**
 * Core TypeScript types and interfaces for the multi-tenant RAG system.
 * These types define the contracts used across all layers.
 */

// ─── Entity Types ───────────────────────────────────────────────────────────────

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  settings: TenantSettings;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantSettings {
  maxDocuments?: number;
  maxFileSizeMb?: number;
  customSystemPrompt?: string;
}

export interface Document {
  id: string;
  tenantId: string;
  filename: string;
  fileSize: number;
  mimeType: string;
  chunkCount: number;
  status: DocumentStatus;
  metadata: DocumentMetadata;
  createdAt: Date;
}

export interface DocumentMetadata {
  pageCount?: number;
  wordCount?: number;
  processingTimeMs?: number;
  error?: string;
}

export interface DocumentChunk {
  id: string;
  tenantId: string;
  documentId: string;
  content: string;
  chunkIndex: number;
  embedding: number[] | null;
  metadata: ChunkMetadata;
  createdAt: Date;
}

export interface ChunkMetadata {
  pageNumber?: number;
  startChar?: number;
  endChar?: number;
}

export interface QueryLog {
  id: string;
  tenantId: string;
  query: string;
  answer: string | null;
  sources: SourceDocument[] | null;
  guardrailFlags: GuardrailFlag[];
  confidence: number | null;
  createdAt: Date;
}

// ─── Enums ──────────────────────────────────────────────────────────────────────

export enum DocumentStatus {
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}

export enum GuardrailAction {
  BLOCK = 'block',
  WARN = 'warn',
  PASS = 'pass',
}

export enum GuardrailType {
  PROMPT_INJECTION = 'prompt_injection',
  CROSS_TENANT = 'cross_tenant',
  LOW_CONFIDENCE = 'low_confidence',
  OUT_OF_SCOPE = 'out_of_scope',
  INPUT_TOO_LONG = 'input_too_long',
  PII_DETECTED = 'pii_detected',
}

// ─── RAG Pipeline Types ─────────────────────────────────────────────────────────

export interface Chunk {
  content: string;
  index: number;
  metadata: ChunkMetadata;
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
  tenantId: string;
  content: string;
  similarity: number;
  metadata: ChunkMetadata;
}

export interface SourceDocument {
  documentId: string;
  chunkId: string;
  content: string;
  similarity: number;
}

export interface GenerationResult {
  answer: string;
  sources: SourceDocument[];
  confidence: number;
  guardrailFlags: GuardrailFlag[];
  cached: boolean;
}

export interface GuardrailFlag {
  type: GuardrailType;
  action: GuardrailAction;
  message: string;
  details?: string;
}

export interface GuardrailResult {
  passed: boolean;
  flags: GuardrailFlag[];
  sanitizedInput?: string;
  fallbackResponse?: string;
}

// ─── Request / Response DTOs ────────────────────────────────────────────────────

export interface CreateTenantRequest {
  name: string;
  slug?: string;
}

export interface CreateTenantResponse {
  tenant: Tenant;
  token: string;
}

export interface UploadDocumentResponse {
  document: Document;
  message: string;
}

export interface QueryRequest {
  query: string;
  topK?: number;
  stream?: boolean;
}

export interface QueryResponse {
  answer: string;
  sources: SourceDocument[];
  confidence: number;
  guardrailFlags: GuardrailFlag[];
  cached: boolean;
}

export interface HealthResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  services: {
    database: ServiceStatus;
    redis: ServiceStatus;
    xai: ServiceStatus;
  };
}

export interface ServiceStatus {
  status: 'up' | 'down';
  latencyMs?: number;
  error?: string;
}

// ─── Error Types ────────────────────────────────────────────────────────────────

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code: string = 'INTERNAL_ERROR',
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, message, 'BAD_REQUEST', details);
  }

  static unauthorized(message = 'Unauthorized'): AppError {
    return new AppError(401, message, 'UNAUTHORIZED');
  }

  static forbidden(message = 'Forbidden'): AppError {
    return new AppError(403, message, 'FORBIDDEN');
  }

  static notFound(resource: string): AppError {
    return new AppError(404, `${resource} not found`, 'NOT_FOUND');
  }

  static conflict(message: string): AppError {
    return new AppError(409, message, 'CONFLICT');
  }

  static tooLarge(message: string): AppError {
    return new AppError(413, message, 'PAYLOAD_TOO_LARGE');
  }

  static internal(message = 'Internal server error'): AppError {
    return new AppError(500, message, 'INTERNAL_ERROR');
  }
}

// ─── Fastify Augmentation ───────────────────────────────────────────────────────

declare module 'fastify' {
  interface FastifyRequest {
    tenantId?: string;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { tenantId: string; tenantName: string };
    user: { tenantId: string; tenantName: string };
  }
}
