import rateLimit from 'express-rate-limit';
import { redisClient } from '../config/database';
import { Request, Response } from 'express';

// Create a custom store using Redis
class RedisStore {
  private prefix: string;

  constructor(prefix: string = 'rl:') {
    this.prefix = prefix;
  }

  async increment(key: string): Promise<{ totalHits: number; resetTime?: Date }> {
    const redisKey = this.prefix + key;
    const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000');

    const multi = redisClient.multi();
    multi.incr(redisKey);
    multi.pExpire(redisKey, windowMs);

    const results = await multi.exec();
    const totalHits = results?.[0] as number || 0;

    return {
      totalHits,
      resetTime: new Date(Date.now() + windowMs),
    };
  }

  async decrement(key: string): Promise<void> {
    const redisKey = this.prefix + key;
    await redisClient.decr(redisKey);
  }

  async resetKey(key: string): Promise<void> {
    const redisKey = this.prefix + key;
    await redisClient.del(redisKey);
  }
}

const store = new RedisStore();

export const rateLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'), // 15 minutes
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100'),
  message: {
    status: 'error',
    message: 'Too many requests, please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  // Use custom Redis store
  handler: (req: Request, res: Response) => {
    res.status(429).json({
      status: 'error',
      message: 'Too many requests from this IP, please try again later.',
      retryAfter: Math.ceil(
        parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000') / 1000
      ),
    });
  },
  skip: (req: Request) => {
    // Skip rate limiting for health checks
    return req.path === '/health';
  },
});

// Stricter rate limiter for authentication endpoints
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // Limit each IP to 5 requests per windowMs
  message: {
    status: 'error',
    message: 'Too many authentication attempts, please try again later.',
  },
  skipSuccessfulRequests: true,
});

// Rate limiter for expensive operations (AI quest generation)
export const expensiveOperationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit each user to 10 AI generations per hour
  message: {
    status: 'error',
    message: 'AI generation limit reached, please try again later.',
  },
});
