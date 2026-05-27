/**
 * Redis client configuration for caching and rate limiting.
 */
import Redis from 'ioredis';
import { config } from './index.js';

/** Redis client instance */
export const redis = new Redis(config.redis.url, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
  retryStrategy(times: number): number | null {
    if (times > 10) {
      console.error('❌ Redis: Max retry attempts reached');
      return null; // stop retrying
    }
    return Math.min(times * 200, 5000);
  },
});

redis.on('connect', () => {
  console.log('✅ Redis connected');
});

redis.on('error', (err) => {
  console.error('❌ Redis connection error:', err.message);
});

/**
 * Connect to Redis. Non-blocking — the app works without Redis (caching disabled).
 */
export async function connectRedis(): Promise<void> {
  try {
    await redis.connect();
  } catch {
    console.warn('⚠️  Redis not available — caching will be disabled');
  }
}

/**
 * Close the Redis connection gracefully.
 */
export async function closeRedis(): Promise<void> {
  try {
    await redis.quit();
  } catch {
    // Ignore errors during shutdown
  }
}

/**
 * Check if Redis is connected and responsive.
 */
export async function isRedisHealthy(): Promise<boolean> {
  try {
    const pong = await redis.ping();
    return pong === 'PONG';
  } catch {
    return false;
  }
}
