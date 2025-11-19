import express, { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authRateLimiter } from '../middleware/rateLimiter';
import {
  generateToken,
  generateRefreshToken,
  verifyRefreshToken,
  authenticate,
  AuthRequest,
} from '../middleware/auth';
import { validateEmail, validatePassword, validateUsername } from '../utils/validation';
import { logger } from '../utils/logger';

const router = express.Router();

// Apply rate limiting to all auth routes
router.use(authRateLimiter);

/**
 * @route   POST /api/v1/auth/register
 * @desc    Register a new user
 * @access  Public
 */
router.post(
  '/register',
  asyncHandler(async (req: Request, res: Response) => {
    const { email, username, password, displayName } = req.body;

    // Validate input
    if (!email || !username || !password) {
      throw new ApplicationError('Email, username, and password are required', 400);
    }

    if (!validateEmail(email)) {
      throw new ApplicationError('Invalid email format', 400);
    }

    if (!validateUsername(username)) {
      throw new ApplicationError(
        'Username must be 3-50 characters and contain only letters, numbers, and underscores',
        400
      );
    }

    if (!validatePassword(password)) {
      throw new ApplicationError(
        'Password must be at least 8 characters and contain uppercase, lowercase, number, and special character',
        400
      );
    }

    // Check if email or username already exists
    const existingUser = await pgPool.query(
      'SELECT id FROM users WHERE email = $1 OR username = $2',
      [email.toLowerCase(), username.toLowerCase()]
    );

    if (existingUser.rows.length > 0) {
      throw new ApplicationError('Email or username already exists', 409);
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Generate referral code
    const referralCode = `LQ${username.substring(0, 3).toUpperCase()}${Math.random()
      .toString(36)
      .substring(2, 8)
      .toUpperCase()}`;

    // Create user
    const result = await pgPool.query(
      `INSERT INTO users (
        email, username, password_hash, display_name, referral_code
      ) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, username, display_name, created_at`,
      [email.toLowerCase(), username.toLowerCase(), passwordHash, displayName || username, referralCode]
    );

    const user = result.rows[0];

    // Generate tokens
    const token = generateToken({
      id: user.id,
      email: user.email,
      username: user.username,
      premium_status: false,
    });

    const refreshToken = generateRefreshToken(user.id);

    logger.info(`New user registered: ${user.id} - ${user.email}`);

    res.status(201).json({
      status: 'success',
      message: 'User registered successfully',
      data: {
        user: {
          id: user.id,
          email: user.email,
          username: user.username,
          displayName: user.display_name,
          createdAt: user.created_at,
        },
        token,
        refreshToken,
      },
    });
  })
);

/**
 * @route   POST /api/v1/auth/login
 * @desc    Login user
 * @access  Public
 */
router.post(
  '/login',
  asyncHandler(async (req: Request, res: Response) => {
    const { emailOrUsername, password } = req.body;

    if (!emailOrUsername || !password) {
      throw new ApplicationError('Email/username and password are required', 400);
    }

    // Find user
    const result = await pgPool.query(
      `SELECT id, email, username, password_hash, display_name, premium_status, is_active
       FROM users WHERE (email = $1 OR username = $1) AND is_active = true`,
      [emailOrUsername.toLowerCase()]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('Invalid credentials', 401);
    }

    const user = result.rows[0];

    // Check password
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);

    if (!isPasswordValid) {
      throw new ApplicationError('Invalid credentials', 401);
    }

    // Generate tokens
    const token = generateToken(user);
    const refreshToken = generateRefreshToken(user.id);

    // Update last login
    await pgPool.query('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1', [
      user.id,
    ]);

    logger.info(`User logged in: ${user.id} - ${user.email}`);

    res.json({
      status: 'success',
      message: 'Login successful',
      data: {
        user: {
          id: user.id,
          email: user.email,
          username: user.username,
          displayName: user.display_name,
          premiumStatus: user.premium_status,
        },
        token,
        refreshToken,
      },
    });
  })
);

/**
 * @route   POST /api/v1/auth/refresh
 * @desc    Refresh access token
 * @access  Public
 */
router.post(
  '/refresh',
  asyncHandler(async (req: Request, res: Response) => {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      throw new ApplicationError('Refresh token is required', 400);
    }

    // Verify refresh token
    const decoded = verifyRefreshToken(refreshToken);

    // Get user
    const result = await pgPool.query(
      'SELECT id, email, username, premium_status FROM users WHERE id = $1 AND is_active = true',
      [decoded.id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('User not found', 404);
    }

    const user = result.rows[0];

    // Generate new access token
    const token = generateToken(user);

    res.json({
      status: 'success',
      data: {
        token,
      },
    });
  })
);

/**
 * @route   GET /api/v1/auth/me
 * @desc    Get current user
 * @access  Private
 */
router.get(
  '/me',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT id, email, username, display_name, avatar_url, personality_type,
              experience_points, level, premium_status, premium_expires_at,
              created_at, last_login, total_quests_completed, total_distance_traveled
       FROM users WHERE id = $1`,
      [req.user!.id]
    );

    const user = result.rows[0];

    res.json({
      status: 'success',
      data: {
        user,
      },
    });
  })
);

/**
 * @route   POST /api/v1/auth/logout
 * @desc    Logout user (client-side token removal)
 * @access  Private
 */
router.post(
  '/logout',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    logger.info(`User logged out: ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Logout successful',
    });
  })
);

/**
 * @route   POST /api/v1/auth/change-password
 * @desc    Change user password
 * @access  Private
 */
router.post(
  '/change-password',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      throw new ApplicationError('Current password and new password are required', 400);
    }

    if (!validatePassword(newPassword)) {
      throw new ApplicationError(
        'New password must be at least 8 characters and contain uppercase, lowercase, number, and special character',
        400
      );
    }

    // Get current password hash
    const result = await pgPool.query('SELECT password_hash FROM users WHERE id = $1', [
      req.user!.id,
    ]);

    const user = result.rows[0];

    // Verify current password
    const isPasswordValid = await bcrypt.compare(currentPassword, user.password_hash);

    if (!isPasswordValid) {
      throw new ApplicationError('Current password is incorrect', 401);
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    const newPasswordHash = await bcrypt.hash(newPassword, salt);

    // Update password
    await pgPool.query('UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [
      newPasswordHash,
      req.user!.id,
    ]);

    logger.info(`Password changed for user: ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Password changed successfully',
    });
  })
);

export default router;
