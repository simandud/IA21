import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pgPool } from '../config/database';
import { ApplicationError } from './errorHandler';
import { logger } from '../utils/logger';

export interface JWTPayload {
  id: string;
  email: string;
  username: string;
  premiumStatus: boolean;
  iat?: number;
  exp?: number;
}

export interface AuthRequest extends Request {
  user?: JWTPayload;
}

export const authenticate = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Get token from header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new ApplicationError('No authentication token provided', 401, true, 'NO_TOKEN');
    }

    const token = authHeader.substring(7);

    // Verify token
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      throw new ApplicationError('JWT secret not configured', 500, false);
    }

    const decoded = jwt.verify(token, jwtSecret) as JWTPayload;

    // Check if user still exists and is active
    const result = await pgPool.query(
      'SELECT id, email, username, premium_status, is_active FROM users WHERE id = $1',
      [decoded.id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('User not found', 401, true, 'USER_NOT_FOUND');
    }

    const user = result.rows[0];

    if (!user.is_active) {
      throw new ApplicationError('User account is inactive', 401, true, 'ACCOUNT_INACTIVE');
    }

    // Attach user to request
    req.user = {
      id: user.id,
      email: user.email,
      username: user.username,
      premiumStatus: user.premium_status,
    };

    // Update last login
    await pgPool.query(
      'UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1',
      [user.id]
    );

    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      logger.error('JWT verification failed:', error);
      next(new ApplicationError('Invalid token', 401, true, 'INVALID_TOKEN'));
    } else if (error instanceof jwt.TokenExpiredError) {
      next(new ApplicationError('Token expired', 401, true, 'TOKEN_EXPIRED'));
    } else {
      next(error);
    }
  }
};

export const optionalAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.substring(7);
    const jwtSecret = process.env.JWT_SECRET;

    if (!jwtSecret) {
      return next();
    }

    const decoded = jwt.verify(token, jwtSecret) as JWTPayload;

    const result = await pgPool.query(
      'SELECT id, email, username, premium_status FROM users WHERE id = $1 AND is_active = true',
      [decoded.id]
    );

    if (result.rows.length > 0) {
      req.user = {
        id: result.rows[0].id,
        email: result.rows[0].email,
        username: result.rows[0].username,
        premiumStatus: result.rows[0].premium_status,
      };
    }

    next();
  } catch (error) {
    // Don't throw errors for optional auth
    next();
  }
};

export const requirePremium = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    throw new ApplicationError('Authentication required', 401);
  }

  if (!req.user.premiumStatus) {
    throw new ApplicationError(
      'Premium subscription required for this feature',
      403,
      true,
      'PREMIUM_REQUIRED'
    );
  }

  next();
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      throw new ApplicationError('Authentication required', 401);
    }

    // Check if user has admin role
    const result = await pgPool.query(
      'SELECT COUNT(*) FROM user_roles WHERE user_id = $1 AND role = $2',
      [req.user.id, 'admin']
    );

    if (parseInt(result.rows[0].count) === 0) {
      throw new ApplicationError('Admin access required', 403, true, 'ADMIN_REQUIRED');
    }

    next();
  } catch (error) {
    next(error);
  }
};

export const generateToken = (user: {
  id: string;
  email: string;
  username: string;
  premium_status: boolean;
}): string => {
  const jwtSecret = process.env.JWT_SECRET;
  const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';

  if (!jwtSecret) {
    throw new ApplicationError('JWT secret not configured', 500, false);
  }

  const payload: JWTPayload = {
    id: user.id,
    email: user.email,
    username: user.username,
    premiumStatus: user.premium_status,
  };

  return jwt.sign(payload, jwtSecret, { expiresIn: jwtExpiresIn });
};

export const generateRefreshToken = (userId: string): string => {
  const refreshSecret = process.env.JWT_REFRESH_SECRET;
  const refreshExpiresIn = process.env.JWT_REFRESH_EXPIRES_IN || '30d';

  if (!refreshSecret) {
    throw new ApplicationError('Refresh token secret not configured', 500, false);
  }

  return jwt.sign({ id: userId }, refreshSecret, { expiresIn: refreshExpiresIn });
};

export const verifyRefreshToken = (token: string): { id: string } => {
  const refreshSecret = process.env.JWT_REFRESH_SECRET;

  if (!refreshSecret) {
    throw new ApplicationError('Refresh token secret not configured', 500, false);
  }

  return jwt.verify(token, refreshSecret) as { id: string };
};
