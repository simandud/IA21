import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/social/search
 * @desc    Search for users
 * @access  Private
 */
router.get(
  '/search',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { q } = req.query;

    if (!q || (q as string).length < 2) {
      throw new ApplicationError('Search query must be at least 2 characters', 400);
    }

    const searchTerm = `%${q}%`;

    const result = await pgPool.query(
      `SELECT
        id, username, display_name, avatar_url, level
       FROM users
       WHERE (username ILIKE $1 OR display_name ILIKE $1)
       AND is_active = true
       AND id != $2
       LIMIT 20`,
      [searchTerm, req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        users: result.rows,
      },
    });
  })
);

/**
 * @route   POST /api/v1/social/friends/request/:userId
 * @desc    Send friend request
 * @access  Private
 */
router.post(
  '/friends/request/:userId',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId } = req.params;

    if (userId === req.user!.id) {
      throw new ApplicationError('Cannot send friend request to yourself', 400);
    }

    // Check if user exists
    const userResult = await pgPool.query(
      'SELECT id FROM users WHERE id = $1 AND is_active = true',
      [userId]
    );

    if (userResult.rows.length === 0) {
      throw new ApplicationError('User not found', 404);
    }

    // Check if connection already exists
    const existingConnection = await pgPool.query(
      `SELECT * FROM social_connections
       WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
      [req.user!.id, userId]
    );

    if (existingConnection.rows.length > 0) {
      throw new ApplicationError('Friend request already exists', 400);
    }

    // Create friend request
    const connectionId = uuidv4();
    await pgPool.query(
      `INSERT INTO social_connections (id, user_id, friend_id, status)
       VALUES ($1, $2, $3, 'pending')`,
      [connectionId, req.user!.id, userId]
    );

    logger.info(`Friend request sent from ${req.user!.id} to ${userId}`);

    res.json({
      status: 'success',
      message: 'Friend request sent',
    });
  })
);

/**
 * @route   POST /api/v1/social/friends/accept/:userId
 * @desc    Accept friend request
 * @access  Private
 */
router.post(
  '/friends/accept/:userId',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId } = req.params;

    // Find pending request
    const result = await pgPool.query(
      `SELECT * FROM social_connections
       WHERE user_id = $1 AND friend_id = $2 AND status = 'pending'`,
      [userId, req.user!.id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('Friend request not found', 404);
    }

    // Update status to accepted
    await pgPool.query(
      `UPDATE social_connections
       SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND friend_id = $2`,
      [userId, req.user!.id]
    );

    // Create reciprocal connection
    const reciprocalId = uuidv4();
    await pgPool.query(
      `INSERT INTO social_connections (id, user_id, friend_id, status, accepted_at)
       VALUES ($1, $2, $3, 'accepted', CURRENT_TIMESTAMP)`,
      [reciprocalId, req.user!.id, userId]
    );

    logger.info(`Friend request accepted: ${userId} <-> ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Friend request accepted',
    });
  })
);

/**
 * @route   DELETE /api/v1/social/friends/:userId
 * @desc    Remove friend
 * @access  Private
 */
router.delete(
  '/friends/:userId',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId } = req.params;

    // Delete both connections
    await pgPool.query(
      `DELETE FROM social_connections
       WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
      [req.user!.id, userId]
    );

    logger.info(`Friendship removed: ${req.user!.id} <-> ${userId}`);

    res.json({
      status: 'success',
      message: 'Friend removed',
    });
  })
);

/**
 * @route   GET /api/v1/social/friends
 * @desc    Get user's friends
 * @access  Private
 */
router.get(
  '/friends',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        u.id, u.username, u.display_name, u.avatar_url, u.level,
        u.last_login, sc.accepted_at
       FROM social_connections sc
       JOIN users u ON u.id = sc.friend_id
       WHERE sc.user_id = $1 AND sc.status = 'accepted'
       ORDER BY u.last_login DESC NULLS LAST`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        friends: result.rows,
        count: result.rows.length,
      },
    });
  })
);

/**
 * @route   GET /api/v1/social/friends/requests
 * @desc    Get pending friend requests
 * @access  Private
 */
router.get(
  '/friends/requests',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        u.id, u.username, u.display_name, u.avatar_url, u.level,
        sc.created_at
       FROM social_connections sc
       JOIN users u ON u.id = sc.user_id
       WHERE sc.friend_id = $1 AND sc.status = 'pending'
       ORDER BY sc.created_at DESC`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        requests: result.rows,
        count: result.rows.length,
      },
    });
  })
);

/**
 * @route   GET /api/v1/social/friends/activity
 * @desc    Get friends' recent activity
 * @access  Private
 */
router.get(
  '/friends/activity',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    // Get quest completions
    const questActivity = await pgPool.query(
      `SELECT
        u.id as user_id, u.username, u.display_name, u.avatar_url,
        q.id as quest_id, q.title as quest_title,
        uqp.completed_at,
        'quest_completed' as activity_type
       FROM user_quest_progress uqp
       JOIN users u ON u.id = uqp.user_id
       JOIN quests q ON q.id = uqp.quest_id
       JOIN social_connections sc ON sc.friend_id = u.id
       WHERE sc.user_id = $1
       AND sc.status = 'accepted'
       AND uqp.status = 'completed'
       AND uqp.completed_at >= NOW() - INTERVAL '7 days'
       ORDER BY uqp.completed_at DESC
       LIMIT 20`,
      [req.user!.id]
    );

    // Get achievement unlocks
    const achievementActivity = await pgPool.query(
      `SELECT
        u.id as user_id, u.username, u.display_name, u.avatar_url,
        a.id as achievement_id, a.name as achievement_name, a.icon_url,
        ua.unlocked_at,
        'achievement_unlocked' as activity_type
       FROM user_achievements ua
       JOIN users u ON u.id = ua.user_id
       JOIN achievements a ON a.id = ua.achievement_id
       JOIN social_connections sc ON sc.friend_id = u.id
       WHERE sc.user_id = $1
       AND sc.status = 'accepted'
       AND ua.unlocked_at >= NOW() - INTERVAL '7 days'
       ORDER BY ua.unlocked_at DESC
       LIMIT 20`,
      [req.user!.id]
    );

    // Combine and sort activities
    const allActivities = [...questActivity.rows, ...achievementActivity.rows].sort((a, b) => {
      const dateA = new Date(a.completed_at || a.unlocked_at);
      const dateB = new Date(b.completed_at || b.unlocked_at);
      return dateB.getTime() - dateA.getTime();
    });

    res.json({
      status: 'success',
      data: {
        activities: allActivities.slice(0, 20),
      },
    });
  })
);

/**
 * @route   POST /api/v1/social/friends/block/:userId
 * @desc    Block a user
 * @access  Private
 */
router.post(
  '/friends/block/:userId',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { userId } = req.params;

    // Remove any existing connections
    await pgPool.query(
      `DELETE FROM social_connections
       WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
      [req.user!.id, userId]
    );

    // Create block entry
    const blockId = uuidv4();
    await pgPool.query(
      `INSERT INTO social_connections (id, user_id, friend_id, status)
       VALUES ($1, $2, $3, 'blocked')`,
      [blockId, req.user!.id, userId]
    );

    logger.info(`User blocked: ${req.user!.id} blocked ${userId}`);

    res.json({
      status: 'success',
      message: 'User blocked',
    });
  })
);

/**
 * @route   GET /api/v1/social/friends/suggestions
 * @desc    Get friend suggestions
 * @access  Private
 */
router.get(
  '/friends/suggestions',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    // Find users with mutual friends or similar interests
    const result = await pgPool.query(
      `SELECT DISTINCT
        u.id, u.username, u.display_name, u.avatar_url, u.level,
        COUNT(DISTINCT sc2.user_id) as mutual_friends
       FROM users u
       LEFT JOIN social_connections sc2 ON sc2.friend_id = u.id
       LEFT JOIN social_connections sc1 ON sc1.friend_id = sc2.user_id AND sc1.user_id = $1
       WHERE u.id != $1
       AND u.is_active = true
       AND NOT EXISTS (
         SELECT 1 FROM social_connections
         WHERE (user_id = $1 AND friend_id = u.id)
         OR (user_id = u.id AND friend_id = $1)
       )
       GROUP BY u.id
       ORDER BY mutual_friends DESC, u.level DESC
       LIMIT 10`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        suggestions: result.rows,
      },
    });
  })
);

export default router;
