import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest, requireAdmin } from '../middleware/auth';
import { validatePaginationParams } from '../utils/validation';
import { logger } from '../utils/logger';

const router = express.Router();

// All admin routes require admin authentication
router.use(authenticate, requireAdmin);

/**
 * @route   GET /api/v1/admin/stats
 * @desc    Get admin dashboard stats
 * @access  Admin
 */
router.get(
  '/stats',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const stats = await getAdminStats();
    res.json({
      status: 'success',
      data: { stats },
    });
  })
);

/**
 * @route   GET /api/v1/admin/users
 * @desc    Get all users with pagination
 * @access  Admin
 */
router.get(
  '/users',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { page, limit } = validatePaginationParams(req.query.page, req.query.limit);
    const offset = (page - 1) * limit;

    const result = await pgPool.query(
      `SELECT
        id, email, username, display_name, personality_type,
        level, experience_points, premium_status, is_active,
        created_at, last_login, total_quests_completed
       FROM users
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    const countResult = await pgPool.query('SELECT COUNT(*) FROM users');

    res.json({
      status: 'success',
      data: {
        users: result.rows,
        pagination: {
          page,
          limit,
          total: parseInt(countResult.rows[0].count),
        },
      },
    });
  })
);

/**
 * @route   PUT /api/v1/admin/users/:id/status
 * @desc    Update user status
 * @access  Admin
 */
router.put(
  '/users/:id/status',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { isActive, premiumStatus } = req.body;

    const updates: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (isActive !== undefined) {
      updates.push(`is_active = $${paramIndex++}`);
      values.push(isActive);
    }

    if (premiumStatus !== undefined) {
      updates.push(`premium_status = $${paramIndex++}`);
      values.push(premiumStatus);
    }

    if (updates.length === 0) {
      throw new ApplicationError('No fields to update', 400);
    }

    values.push(id);

    await pgPool.query(
      `UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${paramIndex}`,
      values
    );

    logger.info(`User ${id} status updated by admin ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'User status updated',
    });
  })
);

/**
 * @route   POST /api/v1/admin/quests
 * @desc    Create quest manually
 * @access  Admin
 */
router.post(
  '/quests',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const {
      title,
      description,
      storyContext,
      questType,
      difficulty,
      personalityMatch,
      latitude,
      longitude,
      radiusMeters,
      requiredLevel,
      experienceReward,
      timeLimit,
      isPremium,
    } = req.body;

    const questId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO quests (
        id, title, description, story_context, quest_type, difficulty,
        personality_match, location, radius_meters, required_level,
        experience_reward, time_limit_minutes, is_premium, is_active,
        success_criteria, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7,
        ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography,
        $10, $11, $12, $13, $14, true, $15, $16) RETURNING *`,
      [
        questId,
        title,
        description,
        storyContext,
        questType,
        difficulty,
        personalityMatch || 'any',
        longitude,
        latitude,
        radiusMeters || 50,
        requiredLevel || 1,
        experienceReward || 100,
        timeLimit,
        isPremium || false,
        JSON.stringify({ type: 'location_check' }),
        req.user!.id,
      ]
    );

    logger.info(`Quest created by admin: ${questId}`);

    res.status(201).json({
      status: 'success',
      message: 'Quest created',
      data: { quest: result.rows[0] },
    });
  })
);

/**
 * @route   DELETE /api/v1/admin/quests/:id
 * @desc    Delete quest
 * @access  Admin
 */
router.delete(
  '/quests/:id',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    await pgPool.query('UPDATE quests SET is_active = false WHERE id = $1', [id]);

    logger.info(`Quest ${id} deactivated by admin ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Quest deactivated',
    });
  })
);

/**
 * @route   POST /api/v1/admin/ar-objects
 * @desc    Create AR object
 * @access  Admin
 */
router.post(
  '/ar-objects',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const {
      name,
      description,
      category,
      modelUrl,
      textureUrl,
      thumbnailUrl,
      price,
      isPremium,
      rarity,
      limitedQuantity,
    } = req.body;

    const objectId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO ar_objects (
        id, name, description, category, model_url, texture_url,
        thumbnail_url, price, is_premium, rarity, limited_quantity,
        is_available
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true) RETURNING *`,
      [
        objectId,
        name,
        description,
        category,
        modelUrl,
        textureUrl,
        thumbnailUrl,
        price || 0,
        isPremium || false,
        rarity || 'common',
        limitedQuantity,
      ]
    );

    logger.info(`AR object created by admin: ${objectId}`);

    res.status(201).json({
      status: 'success',
      message: 'AR object created',
      data: { arObject: result.rows[0] },
    });
  })
);

/**
 * @route   POST /api/v1/admin/achievements
 * @desc    Create achievement
 * @access  Admin
 */
router.post(
  '/achievements',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { name, description, iconUrl, category, criteria, rewardXp, rewardItems, rarity } =
      req.body;

    const achievementId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO achievements (
        id, name, description, icon_url, category, criteria,
        reward_xp, reward_items, rarity
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [
        achievementId,
        name,
        description,
        iconUrl,
        category,
        JSON.stringify(criteria),
        rewardXp,
        JSON.stringify(rewardItems),
        rarity || 'common',
      ]
    );

    logger.info(`Achievement created by admin: ${achievementId}`);

    res.status(201).json({
      status: 'success',
      message: 'Achievement created',
      data: { achievement: result.rows[0] },
    });
  })
);

/**
 * @route   GET /api/v1/admin/analytics
 * @desc    Get platform analytics
 * @access  Admin
 */
router.get(
  '/analytics',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { startDate, endDate } = req.query;

    const analytics = await getPlatformAnalytics(startDate as string, endDate as string);

    res.json({
      status: 'success',
      data: { analytics },
    });
  })
);

/**
 * @route   GET /api/v1/admin/revenue
 * @desc    Get revenue analytics
 * @access  Admin
 */
router.get(
  '/revenue',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { period = 'month' } = req.query;

    const revenue = await getRevenueAnalytics(period as string);

    res.json({
      status: 'success',
      data: { revenue },
    });
  })
);

// Helper functions

async function getAdminStats(): Promise<any> {
  const result = await pgPool.query(`
    SELECT
      (SELECT COUNT(*) FROM users WHERE is_active = true) as total_users,
      (SELECT COUNT(*) FROM users WHERE premium_status = true) as premium_users,
      (SELECT COUNT(*) FROM quests WHERE is_active = true) as active_quests,
      (SELECT COUNT(*) FROM user_quest_progress WHERE status = 'active') as active_quest_instances,
      (SELECT COUNT(*) FROM user_quest_progress WHERE status = 'completed') as completed_quests,
      (SELECT COUNT(*) FROM transactions WHERE status = 'completed') as total_transactions,
      (SELECT SUM(amount) FROM transactions WHERE status = 'completed') as total_revenue,
      (SELECT COUNT(*) FROM multiplayer_sessions WHERE status IN ('waiting', 'in_progress')) as active_multiplayer_sessions
  `);

  return result.rows[0];
}

async function getPlatformAnalytics(startDate?: string, endDate?: string): Promise<any> {
  let dateFilter = '';
  const params: any[] = [];

  if (startDate && endDate) {
    dateFilter = 'WHERE created_at BETWEEN $1 AND $2';
    params.push(startDate, endDate);
  }

  const dailyActiveUsers = await pgPool.query(
    `SELECT
      DATE(last_login) as date,
      COUNT(DISTINCT id) as dau
     FROM users
     WHERE last_login >= NOW() - INTERVAL '30 days'
     GROUP BY DATE(last_login)
     ORDER BY date DESC`
  );

  const questStats = await pgPool.query(
    `SELECT
      quest_type,
      COUNT(*) as count,
      AVG(experience_reward) as avg_reward
     FROM quests
     WHERE is_active = true
     GROUP BY quest_type`
  );

  const userGrowth = await pgPool.query(
    `SELECT
      DATE_TRUNC('day', created_at) as date,
      COUNT(*) as new_users
     FROM users
     WHERE created_at >= NOW() - INTERVAL '30 days'
     GROUP BY DATE_TRUNC('day', created_at)
     ORDER BY date DESC`
  );

  return {
    dailyActiveUsers: dailyActiveUsers.rows,
    questStats: questStats.rows,
    userGrowth: userGrowth.rows,
  };
}

async function getRevenueAnalytics(period: string): Promise<any> {
  let dateRange = "NOW() - INTERVAL '30 days'";

  if (period === 'year') {
    dateRange = "NOW() - INTERVAL '1 year'";
  } else if (period === 'week') {
    dateRange = "NOW() - INTERVAL '7 days'";
  }

  const result = await pgPool.query(
    `SELECT
      DATE_TRUNC('day', created_at) as date,
      transaction_type,
      COUNT(*) as count,
      SUM(amount) as total
     FROM transactions
     WHERE status = 'completed'
     AND created_at >= ${dateRange}
     GROUP BY DATE_TRUNC('day', created_at), transaction_type
     ORDER BY date DESC`
  );

  const topItems = await pgPool.query(
    `SELECT
      item_type,
      item_id,
      COUNT(*) as sales,
      SUM(amount) as revenue
     FROM transactions
     WHERE status = 'completed'
     AND created_at >= ${dateRange}
     GROUP BY item_type, item_id
     ORDER BY revenue DESC
     LIMIT 10`
  );

  return {
    dailyRevenue: result.rows,
    topItems: topItems.rows,
  };
}

export default router;
