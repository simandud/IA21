import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/achievements
 * @desc    Get all achievements
 * @access  Private
 */
router.get(
  '/',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { category, rarity } = req.query;

    let query = `SELECT * FROM achievements WHERE 1=1`;
    const params: any[] = [];
    let paramIndex = 1;

    if (category) {
      query += ` AND category = $${paramIndex++}`;
      params.push(category);
    }

    if (rarity) {
      query += ` AND rarity = $${paramIndex++}`;
      params.push(rarity);
    }

    query += ` ORDER BY category, rarity`;

    const result = await pgPool.query(query, params);

    // Check user's progress on each achievement
    const achievementsWithProgress = await Promise.all(
      result.rows.map(async (achievement) => {
        const progressResult = await pgPool.query(
          'SELECT * FROM user_achievements WHERE user_id = $1 AND achievement_id = $2',
          [req.user!.id, achievement.id]
        );

        return {
          ...achievement,
          unlocked: progressResult.rows.length > 0,
          progress: progressResult.rows[0]?.progress || null,
          unlockedAt: progressResult.rows[0]?.unlocked_at || null,
        };
      })
    );

    res.json({
      status: 'success',
      data: {
        achievements: achievementsWithProgress,
      },
    });
  })
);

/**
 * @route   GET /api/v1/achievements/user
 * @desc    Get user's unlocked achievements
 * @access  Private
 */
router.get(
  '/user',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        ua.*,
        a.name,
        a.description,
        a.icon_url,
        a.category,
        a.rarity
       FROM user_achievements ua
       JOIN achievements a ON a.id = ua.achievement_id
       WHERE ua.user_id = $1
       ORDER BY ua.unlocked_at DESC`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        achievements: result.rows,
        count: result.rows.length,
      },
    });
  })
);

/**
 * @route   GET /api/v1/achievements/:id/progress
 * @desc    Check achievement progress
 * @access  Private
 */
router.get(
  '/:id/progress',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    // Get achievement
    const achievementResult = await pgPool.query(
      'SELECT * FROM achievements WHERE id = $1',
      [id]
    );

    if (achievementResult.rows.length === 0) {
      throw new ApplicationError('Achievement not found', 404);
    }

    const achievement = achievementResult.rows[0];

    // Get user's progress
    const userAchievement = await pgPool.query(
      'SELECT * FROM user_achievements WHERE user_id = $1 AND achievement_id = $2',
      [req.user!.id, id]
    );

    if (userAchievement.rows.length > 0) {
      res.json({
        status: 'success',
        data: {
          achievement,
          unlocked: true,
          progress: userAchievement.rows[0].progress,
          unlockedAt: userAchievement.rows[0].unlocked_at,
        },
      });
      return;
    }

    // Calculate current progress
    const progress = await calculateAchievementProgress(req.user!.id, achievement);

    res.json({
      status: 'success',
      data: {
        achievement,
        unlocked: false,
        progress,
        percentComplete: calculatePercentComplete(progress, achievement.criteria),
      },
    });
  })
);

/**
 * @route   POST /api/v1/achievements/check
 * @desc    Check and unlock achievements
 * @access  Private
 */
router.post(
  '/check',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const newAchievements = await checkAndUnlockAchievements(req.user!.id);

    res.json({
      status: 'success',
      data: {
        newAchievements,
        count: newAchievements.length,
      },
    });
  })
);

// Helper functions

async function calculateAchievementProgress(
  userId: string,
  achievement: any
): Promise<any> {
  const criteria = typeof achievement.criteria === 'string'
    ? JSON.parse(achievement.criteria)
    : achievement.criteria;

  const progress: any = {};

  switch (achievement.category) {
    case 'quests':
      if (criteria.totalQuests) {
        const result = await pgPool.query(
          'SELECT COUNT(*) FROM user_quest_progress WHERE user_id = $1 AND status = $2',
          [userId, 'completed']
        );
        progress.questsCompleted = parseInt(result.rows[0].count);
        progress.required = criteria.totalQuests;
      }
      break;

    case 'exploration':
      if (criteria.distanceTraveled) {
        const result = await pgPool.query(
          'SELECT total_distance_traveled FROM users WHERE id = $1',
          [userId]
        );
        progress.distanceTraveled = result.rows[0].total_distance_traveled;
        progress.required = criteria.distanceTraveled;
      }
      break;

    case 'social':
      if (criteria.friendCount) {
        const result = await pgPool.query(
          'SELECT COUNT(*) FROM social_connections WHERE user_id = $1 AND status = $2',
          [userId, 'accepted']
        );
        progress.friendCount = parseInt(result.rows[0].count);
        progress.required = criteria.friendCount;
      }
      break;

    case 'collection':
      if (criteria.itemCount) {
        const result = await pgPool.query(
          'SELECT COUNT(*) FROM user_inventory WHERE user_id = $1',
          [userId]
        );
        progress.itemCount = parseInt(result.rows[0].count);
        progress.required = criteria.itemCount;
      }
      break;
  }

  return progress;
}

function calculatePercentComplete(progress: any, criteria: any): number {
  const criteriaObj = typeof criteria === 'string' ? JSON.parse(criteria) : criteria;

  if (progress.questsCompleted !== undefined) {
    return Math.min(100, (progress.questsCompleted / progress.required) * 100);
  }

  if (progress.distanceTraveled !== undefined) {
    return Math.min(100, (progress.distanceTraveled / progress.required) * 100);
  }

  if (progress.friendCount !== undefined) {
    return Math.min(100, (progress.friendCount / progress.required) * 100);
  }

  if (progress.itemCount !== undefined) {
    return Math.min(100, (progress.itemCount / progress.required) * 100);
  }

  return 0;
}

async function checkAndUnlockAchievements(userId: string): Promise<any[]> {
  // Get all achievements
  const achievementsResult = await pgPool.query('SELECT * FROM achievements');
  const achievements = achievementsResult.rows;

  // Get already unlocked achievements
  const unlockedResult = await pgPool.query(
    'SELECT achievement_id FROM user_achievements WHERE user_id = $1',
    [userId]
  );
  const unlockedIds = new Set(unlockedResult.rows.map((row) => row.achievement_id));

  const newAchievements: any[] = [];

  for (const achievement of achievements) {
    if (unlockedIds.has(achievement.id)) {
      continue;
    }

    const progress = await calculateAchievementProgress(userId, achievement);
    const percentComplete = calculatePercentComplete(progress, achievement.criteria);

    if (percentComplete >= 100) {
      // Unlock achievement
      await unlockAchievement(userId, achievement);
      newAchievements.push(achievement);
    }
  }

  return newAchievements;
}

async function unlockAchievement(userId: string, achievement: any): Promise<void> {
  const client = await pgPool.connect();

  try {
    await client.query('BEGIN');

    // Add to user achievements
    await client.query(
      `INSERT INTO user_achievements (user_id, achievement_id, progress)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, achievement_id) DO NOTHING`,
      [userId, achievement.id, JSON.stringify({ completed: true })]
    );

    // Award rewards
    if (achievement.reward_xp) {
      await client.query(
        'UPDATE users SET experience_points = experience_points + $1 WHERE id = $2',
        [achievement.reward_xp, userId]
      );
    }

    if (achievement.reward_items) {
      const items = typeof achievement.reward_items === 'string'
        ? JSON.parse(achievement.reward_items)
        : achievement.reward_items;

      for (const item of items) {
        await client.query(
          `INSERT INTO user_inventory (user_id, ar_object_id, acquisition_method, quantity)
           VALUES ($1, $2, 'achievement', $3)
           ON CONFLICT (user_id, ar_object_id)
           DO UPDATE SET quantity = user_inventory.quantity + $3`,
          [userId, item.itemId, item.quantity || 1]
        );
      }
    }

    await client.query('COMMIT');

    logger.info(`Achievement unlocked: ${achievement.id} for user ${userId}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export default router;
