import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest, requirePremium } from '../middleware/auth';
import { expensiveOperationLimiter } from '../middleware/rateLimiter';
import aiQuestGenerator from '../services/aiQuestGenerator';
import locationService from '../services/locationService';
import { validateCoordinates, validatePaginationParams } from '../utils/validation';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/quests/nearby
 * @desc    Get quests near user's location
 * @access  Private
 */
router.get(
  '/nearby',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { latitude, longitude, radius = 1000, difficulty, questType } = req.query;

    if (!latitude || !longitude) {
      throw new ApplicationError('Latitude and longitude are required', 400);
    }

    const lat = parseFloat(latitude as string);
    const lon = parseFloat(longitude as string);
    const radiusMeters = parseInt(radius as string);

    if (!validateCoordinates(lat, lon)) {
      throw new ApplicationError('Invalid coordinates', 400);
    }

    // Get user's personality type for quest matching
    const userResult = await pgPool.query(
      'SELECT personality_type, level, premium_status FROM users WHERE id = $1',
      [req.user!.id]
    );

    const user = userResult.rows[0];

    // Build query
    let query = `
      SELECT
        q.*,
        ST_Distance(
          q.location::geography,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
        ) as distance
      FROM quests q
      WHERE
        q.is_active = true
        AND ST_DWithin(
          q.location::geography,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
          $3
        )
        AND q.required_level <= $4
        AND (q.is_premium = false OR $5 = true)
        AND (q.expiration_date IS NULL OR q.expiration_date > CURRENT_TIMESTAMP)
        AND (q.max_completions IS NULL OR q.current_completions < q.max_completions)
        AND NOT EXISTS (
          SELECT 1 FROM user_quest_progress uqp
          WHERE uqp.user_id = $6
          AND uqp.quest_id = q.id
          AND uqp.status = 'completed'
        )
    `;

    const params: any[] = [lon, lat, radiusMeters, user.level, user.premium_status, req.user!.id];
    let paramIndex = 7;

    if (difficulty) {
      query += ` AND q.difficulty = $${paramIndex}`;
      params.push(difficulty);
      paramIndex++;
    }

    if (questType) {
      query += ` AND q.quest_type = $${paramIndex}`;
      params.push(questType);
      paramIndex++;
    }

    // Prioritize quests matching user's personality
    query += `
      ORDER BY
        CASE WHEN q.personality_match = $${paramIndex} THEN 1
             WHEN q.personality_match = 'any' THEN 2
             ELSE 3 END,
        distance ASC
      LIMIT 50
    `;
    params.push(user.personality_type || 'any');

    const result = await pgPool.query(query, params);

    // Get quest content for each quest
    const questsWithContent = await Promise.all(
      result.rows.map(async (quest) => {
        const content = await locationService.getQuestContent(quest.id);
        return {
          ...quest,
          content,
        };
      })
    );

    res.json({
      status: 'success',
      data: {
        quests: questsWithContent,
        count: result.rows.length,
      },
    });
  })
);

/**
 * @route   POST /api/v1/quests/generate
 * @desc    Generate AI quest at user's location
 * @access  Private
 */
router.post(
  '/generate',
  authenticate,
  expensiveOperationLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { latitude, longitude, placeName, difficulty, questType } = req.body;

    if (!latitude || !longitude) {
      throw new ApplicationError('Location is required', 400);
    }

    if (!validateCoordinates(latitude, longitude)) {
      throw new ApplicationError('Invalid coordinates', 400);
    }

    // Get user's personality type
    const userResult = await pgPool.query(
      'SELECT personality_type, level, premium_status FROM users WHERE id = $1',
      [req.user!.id]
    );

    const user = userResult.rows[0];

    // Generate quest using AI
    const generatedQuest = await aiQuestGenerator.generateQuest({
      userId: req.user!.id,
      location: {
        latitude,
        longitude,
        placeName,
      },
      personalityType: user.personality_type,
      difficulty: difficulty || 'medium',
      questType: questType || 'exploration',
    });

    // Create quest in database
    const questId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO quests (
        id, title, description, story_context, quest_type, difficulty,
        personality_match, location, radius_meters, required_level,
        experience_reward, success_criteria, ai_generated, ai_prompt,
        is_active, created_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography,
        $10, $11, $12, $13, $14, $15, $16, $17
      ) RETURNING *`,
      [
        questId,
        generatedQuest.title,
        generatedQuest.description,
        generatedQuest.storyContext,
        questType || 'exploration',
        difficulty || 'medium',
        user.personality_type,
        longitude,
        latitude,
        50, // radius_meters
        user.level,
        generatedQuest.estimatedDuration * 10, // XP reward
        JSON.stringify({ steps: generatedQuest.narrative.challenges.length }),
        true,
        JSON.stringify({ latitude, longitude, personalityType: user.personality_type }),
        true,
        req.user!.id,
      ]
    );

    const quest = result.rows[0];

    // Save quest content to MongoDB
    await aiQuestGenerator.saveQuestContent(questId, generatedQuest, {
      userId: req.user!.id,
      location: { latitude, longitude, placeName },
      personalityType: user.personality_type,
      difficulty,
      questType,
    });

    logger.info(`AI quest generated: ${questId} by user ${req.user!.id}`);

    res.status(201).json({
      status: 'success',
      message: 'Quest generated successfully',
      data: {
        quest: {
          ...quest,
          narrative: generatedQuest.narrative,
          interactiveElements: generatedQuest.interactiveElements,
        },
      },
    });
  })
);

/**
 * @route   GET /api/v1/quests/:id
 * @desc    Get quest by ID
 * @access  Private
 */
router.get(
  '/:id',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const result = await pgPool.query(
      'SELECT * FROM quests WHERE id = $1 AND is_active = true',
      [id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('Quest not found', 404);
    }

    const quest = result.rows[0];

    // Get quest content
    const content = await locationService.getQuestContent(id);

    // Check if user has progress on this quest
    const progressResult = await pgPool.query(
      'SELECT * FROM user_quest_progress WHERE user_id = $1 AND quest_id = $2',
      [req.user!.id, id]
    );

    res.json({
      status: 'success',
      data: {
        quest: {
          ...quest,
          content,
          userProgress: progressResult.rows[0] || null,
        },
      },
    });
  })
);

/**
 * @route   POST /api/v1/quests/:id/start
 * @desc    Start a quest
 * @access  Private
 */
router.post(
  '/:id/start',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    // Check if quest exists and is available
    const questResult = await pgPool.query(
      `SELECT * FROM quests
       WHERE id = $1
       AND is_active = true
       AND (expiration_date IS NULL OR expiration_date > CURRENT_TIMESTAMP)
       AND (max_completions IS NULL OR current_completions < max_completions)`,
      [id]
    );

    if (questResult.rows.length === 0) {
      throw new ApplicationError('Quest not found or unavailable', 404);
    }

    const quest = questResult.rows[0];

    // Check if user meets requirements
    const userResult = await pgPool.query(
      'SELECT level, premium_status FROM users WHERE id = $1',
      [req.user!.id]
    );

    const user = userResult.rows[0];

    if (quest.required_level > user.level) {
      throw new ApplicationError(`Quest requires level ${quest.required_level}`, 403);
    }

    if (quest.is_premium && !user.premium_status) {
      throw new ApplicationError('Premium subscription required', 403);
    }

    // Check if user already has active quest
    const existingProgress = await pgPool.query(
      'SELECT * FROM user_quest_progress WHERE user_id = $1 AND quest_id = $2',
      [req.user!.id, id]
    );

    if (existingProgress.rows.length > 0) {
      const progress = existingProgress.rows[0];
      if (progress.status === 'completed') {
        throw new ApplicationError('Quest already completed', 400);
      } else if (progress.status === 'active') {
        throw new ApplicationError('Quest already in progress', 400);
      }
    }

    // Check active quest limit
    const activeQuestsResult = await pgPool.query(
      'SELECT COUNT(*) FROM user_quest_progress WHERE user_id = $1 AND status = $2',
      [req.user!.id, 'active']
    );

    const maxActiveQuests = parseInt(process.env.MAX_ACTIVE_QUESTS_PER_USER || '5');
    if (parseInt(activeQuestsResult.rows[0].count) >= maxActiveQuests) {
      throw new ApplicationError(`Maximum ${maxActiveQuests} active quests allowed`, 400);
    }

    // Create quest progress
    const progressId = uuidv4();
    const progressResult = await pgPool.query(
      `INSERT INTO user_quest_progress (
        id, user_id, quest_id, status, progress_data
      ) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [progressId, req.user!.id, id, 'active', JSON.stringify({ currentStep: 0 })]
    );

    logger.info(`Quest started: ${id} by user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Quest started successfully',
      data: {
        progress: progressResult.rows[0],
        quest,
      },
    });
  })
);

/**
 * @route   PUT /api/v1/quests/:id/progress
 * @desc    Update quest progress
 * @access  Private
 */
router.put(
  '/:id/progress',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { progressData, status } = req.body;

    // Get current progress
    const progressResult = await pgPool.query(
      'SELECT * FROM user_quest_progress WHERE user_id = $1 AND quest_id = $2',
      [req.user!.id, id]
    );

    if (progressResult.rows.length === 0) {
      throw new ApplicationError('Quest not started', 400);
    }

    const currentProgress = progressResult.rows[0];

    if (currentProgress.status === 'completed') {
      throw new ApplicationError('Quest already completed', 400);
    }

    // Update progress
    const updatedProgress = await pgPool.query(
      `UPDATE user_quest_progress
       SET progress_data = $1, status = $2, last_updated = CURRENT_TIMESTAMP
       WHERE user_id = $3 AND quest_id = $4
       RETURNING *`,
      [
        JSON.stringify(progressData),
        status || currentProgress.status,
        req.user!.id,
        id,
      ]
    );

    res.json({
      status: 'success',
      data: {
        progress: updatedProgress.rows[0],
      },
    });
  })
);

/**
 * @route   POST /api/v1/quests/:id/complete
 * @desc    Complete a quest
 * @access  Private
 */
router.post(
  '/:id/complete',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { rating, feedback, completionData } = req.body;

    // Get quest and progress
    const questResult = await pgPool.query('SELECT * FROM quests WHERE id = $1', [id]);
    const progressResult = await pgPool.query(
      'SELECT * FROM user_quest_progress WHERE user_id = $1 AND quest_id = $2',
      [req.user!.id, id]
    );

    if (questResult.rows.length === 0) {
      throw new ApplicationError('Quest not found', 404);
    }

    if (progressResult.rows.length === 0) {
      throw new ApplicationError('Quest not started', 400);
    }

    const quest = questResult.rows[0];
    const progress = progressResult.rows[0];

    if (progress.status === 'completed') {
      throw new ApplicationError('Quest already completed', 400);
    }

    const completionTime = Math.floor(
      (Date.now() - new Date(progress.started_at).getTime()) / 1000
    );

    // Update progress
    await pgPool.query(
      `UPDATE user_quest_progress
       SET status = 'completed',
           completed_at = CURRENT_TIMESTAMP,
           completion_time_seconds = $1,
           rating = $2,
           feedback = $3
       WHERE user_id = $4 AND quest_id = $5`,
      [completionTime, rating, feedback, req.user!.id, id]
    );

    // Update quest completion count
    await pgPool.query(
      'UPDATE quests SET current_completions = current_completions + 1 WHERE id = $1',
      [id]
    );

    // Award experience and rewards
    const rewards = await locationService.awardQuestRewards(
      req.user!.id,
      quest
    );

    logger.info(`Quest completed: ${id} by user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Quest completed successfully!',
      data: {
        rewards,
        completionTime,
      },
    });
  })
);

/**
 * @route   GET /api/v1/quests/user/active
 * @desc    Get user's active quests
 * @access  Private
 */
router.get(
  '/user/active',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT q.*, uqp.progress_data, uqp.started_at, uqp.last_updated
       FROM user_quest_progress uqp
       JOIN quests q ON q.id = uqp.quest_id
       WHERE uqp.user_id = $1 AND uqp.status = 'active'
       ORDER BY uqp.started_at DESC`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        quests: result.rows,
      },
    });
  })
);

/**
 * @route   GET /api/v1/quests/user/completed
 * @desc    Get user's completed quests
 * @access  Private
 */
router.get(
  '/user/completed',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { page, limit } = validatePaginationParams(req.query.page, req.query.limit);
    const offset = (page - 1) * limit;

    const result = await pgPool.query(
      `SELECT q.*, uqp.completed_at, uqp.completion_time_seconds, uqp.rating
       FROM user_quest_progress uqp
       JOIN quests q ON q.id = uqp.quest_id
       WHERE uqp.user_id = $1 AND uqp.status = 'completed'
       ORDER BY uqp.completed_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user!.id, limit, offset]
    );

    const countResult = await pgPool.query(
      'SELECT COUNT(*) FROM user_quest_progress WHERE user_id = $1 AND status = $2',
      [req.user!.id, 'completed']
    );

    res.json({
      status: 'success',
      data: {
        quests: result.rows,
        pagination: {
          page,
          limit,
          total: parseInt(countResult.rows[0].count),
        },
      },
    });
  })
);

export default router;
