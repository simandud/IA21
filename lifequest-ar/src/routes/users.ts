import express, { Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import UserPreferences from '../models/mongodb/UserPreferences';
import { validateEmail, validatePhoneNumber } from '../utils/validation';
import { uploadToS3, deleteFromS3 } from '../services/s3Service';
import { logger } from '../utils/logger';

const router = express.Router();

// Configure multer for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  },
});

/**
 * @route   GET /api/v1/users/profile
 * @desc    Get user profile
 * @access  Private
 */
router.get(
  '/profile',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        id, email, username, display_name, avatar_url, personality_type,
        experience_points, level, premium_status, premium_expires_at,
        created_at, last_login, total_quests_completed, total_distance_traveled,
        phone_number, country_code, timezone, preferred_language, referral_code
       FROM users WHERE id = $1`,
      [req.user!.id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('User not found', 404);
    }

    const user = result.rows[0];

    // Get user preferences from MongoDB
    const preferences = await UserPreferences.findOne({ userId: req.user!.id });

    res.json({
      status: 'success',
      data: {
        user: {
          ...user,
          preferences,
        },
      },
    });
  })
);

/**
 * @route   PUT /api/v1/users/profile
 * @desc    Update user profile
 * @access  Private
 */
router.put(
  '/profile',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const {
      displayName,
      phoneNumber,
      birthDate,
      countryCode,
      timezone,
      preferredLanguage,
    } = req.body;

    // Validate phone number if provided
    if (phoneNumber && !validatePhoneNumber(phoneNumber)) {
      throw new ApplicationError('Invalid phone number format', 400);
    }

    const updates: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (displayName !== undefined) {
      updates.push(`display_name = $${paramIndex++}`);
      values.push(displayName);
    }

    if (phoneNumber !== undefined) {
      updates.push(`phone_number = $${paramIndex++}`);
      values.push(phoneNumber);
    }

    if (birthDate !== undefined) {
      updates.push(`birth_date = $${paramIndex++}`);
      values.push(birthDate);
    }

    if (countryCode !== undefined) {
      updates.push(`country_code = $${paramIndex++}`);
      values.push(countryCode);
    }

    if (timezone !== undefined) {
      updates.push(`timezone = $${paramIndex++}`);
      values.push(timezone);
    }

    if (preferredLanguage !== undefined) {
      updates.push(`preferred_language = $${paramIndex++}`);
      values.push(preferredLanguage);
    }

    if (updates.length === 0) {
      throw new ApplicationError('No fields to update', 400);
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    values.push(req.user!.id);

    const query = `UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex} RETURNING *`;

    const result = await pgPool.query(query, values);

    logger.info(`Profile updated for user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Profile updated successfully',
      data: {
        user: result.rows[0],
      },
    });
  })
);

/**
 * @route   POST /api/v1/users/avatar
 * @desc    Upload user avatar
 * @access  Private
 */
router.post(
  '/avatar',
  authenticate,
  upload.single('avatar'),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!req.file) {
      throw new ApplicationError('No file uploaded', 400);
    }

    // Get current avatar URL to delete old one
    const userResult = await pgPool.query('SELECT avatar_url FROM users WHERE id = $1', [
      req.user!.id,
    ]);

    const oldAvatarUrl = userResult.rows[0]?.avatar_url;

    // Process image
    const processedImage = await sharp(req.file.buffer)
      .resize(300, 300, { fit: 'cover' })
      .jpeg({ quality: 90 })
      .toBuffer();

    // Upload to S3
    const fileName = `avatars/${req.user!.id}/${uuidv4()}.jpg`;
    const avatarUrl = await uploadToS3(fileName, processedImage, 'image/jpeg');

    // Update user avatar URL
    await pgPool.query(
      'UPDATE users SET avatar_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [avatarUrl, req.user!.id]
    );

    // Delete old avatar if exists
    if (oldAvatarUrl) {
      try {
        await deleteFromS3(oldAvatarUrl);
      } catch (error) {
        logger.error('Error deleting old avatar:', error);
      }
    }

    logger.info(`Avatar uploaded for user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Avatar uploaded successfully',
      data: {
        avatarUrl,
      },
    });
  })
);

/**
 * @route   GET /api/v1/users/stats
 * @desc    Get user statistics
 * @access  Private
 */
router.get(
  '/stats',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user!.id;

    // Get basic stats from PostgreSQL
    const statsResult = await pgPool.query(
      `SELECT
        u.experience_points,
        u.level,
        u.total_quests_completed,
        u.total_distance_traveled,
        COUNT(DISTINCT uqp.id) FILTER (WHERE uqp.status = 'active') as active_quests,
        COUNT(DISTINCT f.id) as friend_count,
        COUNT(DISTINCT ui.id) as inventory_count,
        COUNT(DISTINCT ua.id) as achievement_count
       FROM users u
       LEFT JOIN user_quest_progress uqp ON u.id = uqp.user_id
       LEFT JOIN social_connections f ON u.id = f.user_id AND f.status = 'accepted'
       LEFT JOIN user_inventory ui ON u.id = ui.user_id
       LEFT JOIN user_achievements ua ON u.id = ua.user_id
       WHERE u.id = $1
       GROUP BY u.id`,
      [userId]
    );

    const stats = statsResult.rows[0];

    // Get quest stats
    const questStatsResult = await pgPool.query(
      `SELECT
        AVG(uqp.completion_time_seconds) as avg_completion_time,
        AVG(uqp.rating) as avg_rating,
        COUNT(DISTINCT q.quest_type) as quest_types_completed,
        mode() WITHIN GROUP (ORDER BY q.difficulty) as favorite_difficulty
       FROM user_quest_progress uqp
       JOIN quests q ON q.id = uqp.quest_id
       WHERE uqp.user_id = $1 AND uqp.status = 'completed'`,
      [userId]
    );

    const questStats = questStatsResult.rows[0];

    // Get leaderboard rank
    const rankResult = await pgPool.query(
      `SELECT rank
       FROM (
         SELECT id, RANK() OVER (ORDER BY experience_points DESC) as rank
         FROM users
       ) ranked
       WHERE id = $1`,
      [userId]
    );

    const rank = rankResult.rows[0]?.rank || 0;

    res.json({
      status: 'success',
      data: {
        stats: {
          ...stats,
          ...questStats,
          globalRank: rank,
        },
      },
    });
  })
);

/**
 * @route   GET /api/v1/users/:id/public
 * @desc    Get public user profile
 * @access  Public
 */
router.get(
  '/:id/public',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const result = await pgPool.query(
      `SELECT
        id, username, display_name, avatar_url, level,
        total_quests_completed, total_distance_traveled, created_at
       FROM users
       WHERE id = $1 AND is_active = true`,
      [id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('User not found', 404);
    }

    const user = result.rows[0];

    // Get recent achievements
    const achievementsResult = await pgPool.query(
      `SELECT a.name, a.icon_url, ua.unlocked_at
       FROM user_achievements ua
       JOIN achievements a ON a.id = ua.achievement_id
       WHERE ua.user_id = $1
       ORDER BY ua.unlocked_at DESC
       LIMIT 5`,
      [id]
    );

    res.json({
      status: 'success',
      data: {
        user: {
          ...user,
          recentAchievements: achievementsResult.rows,
        },
      },
    });
  })
);

/**
 * @route   DELETE /api/v1/users/account
 * @desc    Delete user account
 * @access  Private
 */
router.delete(
  '/account',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user!.id;

    // Soft delete - mark as inactive
    await pgPool.query(
      `UPDATE users
       SET is_active = false,
           email = CONCAT('deleted_', id, '@deleted.com'),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [userId]
    );

    logger.info(`User account deleted: ${userId}`);

    res.json({
      status: 'success',
      message: 'Account deleted successfully',
    });
  })
);

export default router;
