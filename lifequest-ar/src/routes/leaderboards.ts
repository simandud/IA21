import express, { Response } from 'express';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest, optionalAuth } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/leaderboards/:type
 * @desc    Get leaderboard
 * @access  Public
 */
router.get(
  '/:type',
  optionalAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { type } = req.params;
    const { period = 'all_time', limit = 100, region } = req.query;

    const limitNum = Math.min(parseInt(limit as string) || 100, 100);

    let leaderboard: any[];

    switch (type) {
      case 'global_xp':
        leaderboard = await getGlobalXPLeaderboard(limitNum, period as string, region as string);
        break;

      case 'monthly_quests':
        leaderboard = await getMonthlyQuestsLeaderboard(limitNum, region as string);
        break;

      case 'region_distance':
        leaderboard = await getRegionDistanceLeaderboard(limitNum, region as string);
        break;

      case 'weekly_achievements':
        leaderboard = await getWeeklyAchievementsLeaderboard(limitNum);
        break;

      default:
        throw new ApplicationError('Invalid leaderboard type', 400);
    }

    res.json({
      status: 'success',
      data: {
        leaderboard,
        type,
        period,
        region: region || 'global',
      },
    });
  })
);

/**
 * @route   GET /api/v1/leaderboards/:type/rank
 * @desc    Get user's rank in leaderboard
 * @access  Private
 */
router.get(
  '/:type/rank',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { type } = req.params;
    const { period = 'all_time' } = req.query;

    let rank: number;
    let score: number;
    let totalUsers: number;

    switch (type) {
      case 'global_xp':
        ({ rank, score, totalUsers } = await getUserXPRank(req.user!.id));
        break;

      case 'monthly_quests':
        ({ rank, score, totalUsers } = await getUserMonthlyQuestsRank(req.user!.id));
        break;

      case 'region_distance':
        ({ rank, score, totalUsers } = await getUserDistanceRank(req.user!.id));
        break;

      default:
        throw new ApplicationError('Invalid leaderboard type', 400);
    }

    res.json({
      status: 'success',
      data: {
        rank,
        score,
        totalUsers,
        percentile: ((totalUsers - rank) / totalUsers) * 100,
      },
    });
  })
);

/**
 * @route   POST /api/v1/leaderboards/update
 * @desc    Update leaderboard entries (internal use)
 * @access  Private
 */
router.post(
  '/update',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await updateLeaderboards(req.user!.id);

    res.json({
      status: 'success',
      message: 'Leaderboards updated',
    });
  })
);

// Helper functions

async function getGlobalXPLeaderboard(
  limit: number,
  period: string,
  region?: string
): Promise<any[]> {
  let query = `
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.avatar_url,
      u.level,
      u.experience_points as score,
      u.country_code,
      ROW_NUMBER() OVER (ORDER BY u.experience_points DESC) as rank
    FROM users u
    WHERE u.is_active = true
  `;

  const params: any[] = [];
  let paramIndex = 1;

  if (region) {
    query += ` AND u.country_code = $${paramIndex++}`;
    params.push(region);
  }

  query += ` ORDER BY u.experience_points DESC LIMIT $${paramIndex}`;
  params.push(limit);

  const result = await pgPool.query(query, params);
  return result.rows;
}

async function getMonthlyQuestsLeaderboard(limit: number, region?: string): Promise<any[]> {
  let query = `
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.avatar_url,
      u.level,
      COUNT(uqp.id) as score,
      u.country_code,
      ROW_NUMBER() OVER (ORDER BY COUNT(uqp.id) DESC) as rank
    FROM users u
    LEFT JOIN user_quest_progress uqp ON u.id = uqp.user_id
      AND uqp.status = 'completed'
      AND uqp.completed_at >= date_trunc('month', CURRENT_TIMESTAMP)
    WHERE u.is_active = true
  `;

  const params: any[] = [];
  let paramIndex = 1;

  if (region) {
    query += ` AND u.country_code = $${paramIndex++}`;
    params.push(region);
  }

  query += ` GROUP BY u.id ORDER BY score DESC LIMIT $${paramIndex}`;
  params.push(limit);

  const result = await pgPool.query(query, params);
  return result.rows;
}

async function getRegionDistanceLeaderboard(limit: number, region?: string): Promise<any[]> {
  let query = `
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.avatar_url,
      u.level,
      u.total_distance_traveled as score,
      u.country_code,
      ROW_NUMBER() OVER (ORDER BY u.total_distance_traveled DESC) as rank
    FROM users u
    WHERE u.is_active = true
  `;

  const params: any[] = [];
  let paramIndex = 1;

  if (region) {
    query += ` AND u.country_code = $${paramIndex++}`;
    params.push(region);
  }

  query += ` ORDER BY u.total_distance_traveled DESC LIMIT $${paramIndex}`;
  params.push(limit);

  const result = await pgPool.query(query, params);
  return result.rows;
}

async function getWeeklyAchievementsLeaderboard(limit: number): Promise<any[]> {
  const query = `
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.avatar_url,
      u.level,
      COUNT(ua.id) as score,
      ROW_NUMBER() OVER (ORDER BY COUNT(ua.id) DESC) as rank
    FROM users u
    LEFT JOIN user_achievements ua ON u.id = ua.user_id
      AND ua.unlocked_at >= date_trunc('week', CURRENT_TIMESTAMP)
    WHERE u.is_active = true
    GROUP BY u.id
    ORDER BY score DESC
    LIMIT $1
  `;

  const result = await pgPool.query(query, [limit]);
  return result.rows;
}

async function getUserXPRank(userId: string): Promise<{ rank: number; score: number; totalUsers: number }> {
  const result = await pgPool.query(
    `SELECT
      (SELECT experience_points FROM users WHERE id = $1) as score,
      (SELECT COUNT(*) FROM users WHERE is_active = true) as total_users,
      (SELECT COUNT(*) + 1 FROM users WHERE experience_points > (SELECT experience_points FROM users WHERE id = $1) AND is_active = true) as rank`,
    [userId]
  );

  return {
    rank: parseInt(result.rows[0].rank),
    score: parseInt(result.rows[0].score),
    totalUsers: parseInt(result.rows[0].total_users),
  };
}

async function getUserMonthlyQuestsRank(userId: string): Promise<{ rank: number; score: number; totalUsers: number }> {
  const scoreResult = await pgPool.query(
    `SELECT COUNT(*) as score
     FROM user_quest_progress
     WHERE user_id = $1
     AND status = 'completed'
     AND completed_at >= date_trunc('month', CURRENT_TIMESTAMP)`,
    [userId]
  );

  const score = parseInt(scoreResult.rows[0].score);

  const rankResult = await pgPool.query(
    `SELECT COUNT(*) + 1 as rank
     FROM (
       SELECT user_id, COUNT(*) as quest_count
       FROM user_quest_progress
       WHERE status = 'completed'
       AND completed_at >= date_trunc('month', CURRENT_TIMESTAMP)
       GROUP BY user_id
       HAVING COUNT(*) > $1
     ) subquery`,
    [score]
  );

  const totalUsersResult = await pgPool.query(
    'SELECT COUNT(DISTINCT user_id) as total FROM user_quest_progress'
  );

  return {
    rank: parseInt(rankResult.rows[0].rank),
    score,
    totalUsers: parseInt(totalUsersResult.rows[0].total),
  };
}

async function getUserDistanceRank(userId: string): Promise<{ rank: number; score: number; totalUsers: number }> {
  const result = await pgPool.query(
    `SELECT
      (SELECT total_distance_traveled FROM users WHERE id = $1) as score,
      (SELECT COUNT(*) FROM users WHERE is_active = true) as total_users,
      (SELECT COUNT(*) + 1 FROM users WHERE total_distance_traveled > (SELECT total_distance_traveled FROM users WHERE id = $1) AND is_active = true) as rank`,
    [userId]
  );

  return {
    rank: parseInt(result.rows[0].rank),
    score: parseFloat(result.rows[0].score),
    totalUsers: parseInt(result.rows[0].total_users),
  };
}

async function updateLeaderboards(userId: string): Promise<void> {
  const client = await pgPool.connect();

  try {
    await client.query('BEGIN');

    // Get user stats
    const userResult = await client.query(
      `SELECT experience_points, total_distance_traveled, country_code
       FROM users WHERE id = $1`,
      [userId]
    );

    const user = userResult.rows[0];

    // Update global XP leaderboard
    await client.query(
      `INSERT INTO leaderboards (user_id, leaderboard_type, score, time_period, region)
       VALUES ($1, 'global_xp', $2, 'all_time', 'global')
       ON CONFLICT (user_id, leaderboard_type, time_period, region)
       DO UPDATE SET score = $2, last_updated = CURRENT_TIMESTAMP`,
      [userId, user.experience_points]
    );

    // Update region distance leaderboard
    if (user.country_code) {
      await client.query(
        `INSERT INTO leaderboards (user_id, leaderboard_type, score, time_period, region)
         VALUES ($1, 'region_distance', $2, 'all_time', $3)
         ON CONFLICT (user_id, leaderboard_type, time_period, region)
         DO UPDATE SET score = $2, last_updated = CURRENT_TIMESTAMP`,
        [userId, user.total_distance_traveled, user.country_code]
      );
    }

    // Get monthly quest count
    const monthlyQuestsResult = await client.query(
      `SELECT COUNT(*) as count
       FROM user_quest_progress
       WHERE user_id = $1
       AND status = 'completed'
       AND completed_at >= date_trunc('month', CURRENT_TIMESTAMP)`,
      [userId]
    );

    const monthlyQuests = parseInt(monthlyQuestsResult.rows[0].count);

    await client.query(
      `INSERT INTO leaderboards (user_id, leaderboard_type, score, time_period, region)
       VALUES ($1, 'monthly_quests', $2, 'monthly', 'global')
       ON CONFLICT (user_id, leaderboard_type, time_period, region)
       DO UPDATE SET score = $2, last_updated = CURRENT_TIMESTAMP`,
      [userId, monthlyQuests]
    );

    await client.query('COMMIT');

    logger.info(`Leaderboards updated for user ${userId}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export default router;
