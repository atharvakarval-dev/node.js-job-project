/**
 * Centralized application configuration.
 * Reads from environment variables with sensible defaults.
 */
import dotenv from 'dotenv';

dotenv.config();

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function optionalEnv(key: string, defaultValue: string): string {
  return process.env[key] ?? defaultValue;
}

function optionalInt(key: string, defaultValue: number): number {
  const raw = process.env[key];
  if (!raw) return defaultValue;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) return defaultValue;
  return parsed;
}

function optionalFloat(key: string, defaultValue: number): number {
  const raw = process.env[key];
  if (!raw) return defaultValue;
  const parsed = parseFloat(raw);
  if (isNaN(parsed)) return defaultValue;
  return parsed;
}

export const config = {
  server: {
    port: optionalInt('PORT', 3000),
    host: optionalEnv('HOST', '0.0.0.0'),
    nodeEnv: optionalEnv('NODE_ENV', 'development'),
    logLevel: optionalEnv('LOG_LEVEL', 'info'),
  },

  database: {
    url: requireEnv('DATABASE_URL'),
  },

  redis: {
    url: optionalEnv('REDIS_URL', 'redis://localhost:6379'),
  },

  xai: {
    apiKey: requireEnv('GROK_API_KEY'),
    baseURL: optionalEnv('XAI_BASE_URL', 'https://api.x.ai/v1'),
    embeddingModel: optionalEnv('EMBEDDING_MODEL', 'text-embedding-3-small'),
    embeddingDimensions: optionalInt('EMBEDDING_DIMENSIONS', 1536),
    llmModel: optionalEnv('LLM_MODEL', 'grok-2-latest'),
  },

  auth: {
    jwtSecret: requireEnv('JWT_SECRET'),
    jwtExpiresIn: optionalEnv('JWT_EXPIRES_IN', '7d'),
  },

  rag: {
    chunkSize: optionalInt('CHUNK_SIZE', 800),
    chunkOverlap: optionalInt('CHUNK_OVERLAP', 200),
    topK: optionalInt('TOP_K', 5),
    similarityThreshold: optionalFloat('SIMILARITY_THRESHOLD', 0.3),
  },

  rateLimit: {
    max: optionalInt('RATE_LIMIT_MAX', 100),
    windowMs: optionalInt('RATE_LIMIT_WINDOW_MS', 60000),
  },

  upload: {
    maxFileSizeMb: optionalInt('MAX_FILE_SIZE_MB', 10),
    get maxFileSizeBytes(): number {
      return this.maxFileSizeMb * 1024 * 1024;
    },
  },
} as const;

export type Config = typeof config;
