import express, { Response } from 'express';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import UserPreferences from '../models/mongodb/UserPreferences';
import { pgPool } from '../config/database';
import { logger } from '../utils/logger';

const router = express.Router();

// Personality assessment questions
const PERSONALITY_QUESTIONS = [
  {
    id: 1,
    question: "When you're exploring a new place, you prefer to:",
    options: [
      { value: 'adventurer', text: 'Discover hidden paths and unexpected places' },
      { value: 'strategist', text: 'Plan the most efficient route to see everything' },
      { value: 'storyteller', text: 'Learn the history and stories behind each location' },
    ],
  },
  {
    id: 2,
    question: 'In a game, you find most satisfaction in:',
    options: [
      { value: 'adventurer', text: 'Completing difficult challenges and beating high scores' },
      { value: 'strategist', text: 'Optimizing your strategy and mastering game mechanics' },
      { value: 'storyteller', text: 'Experiencing the narrative and character development' },
    ],
  },
  {
    id: 3,
    question: 'When faced with a puzzle, you:',
    options: [
      { value: 'adventurer', text: 'Try different approaches until something works' },
      { value: 'strategist', text: 'Analyze the problem systematically before acting' },
      { value: 'storyteller', text: 'Think about why the puzzle exists in the story context' },
    ],
  },
  {
    id: 4,
    question: 'You prefer quests that involve:',
    options: [
      { value: 'adventurer', text: 'Physical exploration and action-oriented tasks' },
      { value: 'strategist', text: 'Problem-solving and logical challenges' },
      { value: 'storyteller', text: 'Rich narratives and meaningful character interactions' },
    ],
  },
  {
    id: 5,
    question: 'When playing with friends, you typically:',
    options: [
      { value: 'adventurer', text: 'Lead the group into new adventures' },
      { value: 'strategist', text: 'Coordinate and plan group activities' },
      { value: 'storyteller', text: 'Share experiences and create memorable moments' },
    ],
  },
  {
    id: 6,
    question: 'You feel most accomplished when you:',
    options: [
      { value: 'adventurer', text: 'Discover something no one else has found' },
      { value: 'strategist', text: 'Execute a perfect plan' },
      { value: 'storyteller', text: 'Complete a meaningful quest arc' },
    ],
  },
  {
    id: 7,
    question: 'Your ideal quest duration is:',
    options: [
      { value: 'adventurer', text: 'Quick, intense experiences' },
      { value: 'strategist', text: 'Medium-length with clear objectives' },
      { value: 'storyteller', text: 'Long, immersive journeys' },
    ],
  },
  {
    id: 8,
    question: 'When you receive a quest, you first:',
    options: [
      { value: 'adventurer', text: 'Jump right in and figure it out as you go' },
      { value: 'strategist', text: 'Review all requirements and plan your approach' },
      { value: 'storyteller', text: 'Read the background story and context' },
    ],
  },
];

/**
 * @route   GET /api/v1/personality/assessment
 * @desc    Get personality assessment questions
 * @access  Private
 */
router.get(
  '/assessment',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.json({
      status: 'success',
      data: {
        questions: PERSONALITY_QUESTIONS,
        version: 1,
      },
    });
  })
);

/**
 * @route   POST /api/v1/personality/assessment
 * @desc    Submit personality assessment
 * @access  Private
 */
router.post(
  '/assessment',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { answers } = req.body;

    if (!answers || answers.length !== PERSONALITY_QUESTIONS.length) {
      throw new ApplicationError('Invalid answers', 400);
    }

    // Calculate scores
    const scores = {
      adventurer: 0,
      strategist: 0,
      storyteller: 0,
    };

    answers.forEach((answer: string) => {
      if (answer in scores) {
        scores[answer as keyof typeof scores]++;
      }
    });

    // Determine dominant trait
    let dominantTrait: string = 'adventurer';
    let maxScore = scores.adventurer;

    if (scores.strategist > maxScore) {
      dominantTrait = 'strategist';
      maxScore = scores.strategist;
    }

    if (scores.storyteller > maxScore) {
      dominantTrait = 'storyteller';
      maxScore = scores.storyteller;
    }

    const results = {
      dominantTrait,
      scores: {
        adventurer: (scores.adventurer / PERSONALITY_QUESTIONS.length) * 100,
        strategist: (scores.strategist / PERSONALITY_QUESTIONS.length) * 100,
        storyteller: (scores.storyteller / PERSONALITY_QUESTIONS.length) * 100,
      },
    };

    // Save to database
    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Update user personality type
      await client.query(
        'UPDATE users SET personality_type = $1 WHERE id = $2',
        [dominantTrait, req.user!.id]
      );

      // Save assessment to PostgreSQL
      await client.query(
        `INSERT INTO personality_assessments (
          user_id, assessment_type, questions, answers, results,
          adventurer_score, strategist_score, storyteller_score, dominant_trait
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          req.user!.id,
          'initial',
          JSON.stringify(PERSONALITY_QUESTIONS),
          JSON.stringify(answers),
          JSON.stringify(results),
          Math.round(results.scores.adventurer),
          Math.round(results.scores.strategist),
          Math.round(results.scores.storyteller),
          dominantTrait,
        ]
      );

      // Update user preferences in MongoDB
      await UserPreferences.findOneAndUpdate(
        { userId: req.user!.id },
        {
          $set: {
            'personalityProfile.dominantTrait': dominantTrait,
            'personalityProfile.traitScores': {
              adventurer: Math.round(results.scores.adventurer),
              strategist: Math.round(results.scores.strategist),
              storyteller: Math.round(results.scores.storyteller),
            },
            'personalityProfile.assessmentVersion': 1,
          },
        },
        { upsert: true }
      );

      await client.query('COMMIT');

      logger.info(`Personality assessment completed for user ${req.user!.id}: ${dominantTrait}`);

      res.json({
        status: 'success',
        message: 'Assessment completed',
        data: {
          results,
        },
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  })
);

/**
 * @route   GET /api/v1/personality/preferences
 * @desc    Get user preferences
 * @access  Private
 */
router.get(
  '/preferences',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    let preferences = await UserPreferences.findOne({ userId: req.user!.id });

    if (!preferences) {
      // Create default preferences
      preferences = new UserPreferences({
        userId: req.user!.id,
        gameplayPreferences: {
          difficulty: 'medium',
          questTypes: [],
          preferredPlayTimes: [],
          maxTravelDistance: 5000,
          enableMultiplayer: true,
          autoAcceptFriendRequests: false,
        },
      });

      await preferences.save();
    }

    res.json({
      status: 'success',
      data: {
        preferences,
      },
    });
  })
);

/**
 * @route   PUT /api/v1/personality/preferences
 * @desc    Update user preferences
 * @access  Private
 */
router.put(
  '/preferences',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const updates = req.body;

    const preferences = await UserPreferences.findOneAndUpdate(
      { userId: req.user!.id },
      { $set: updates },
      { upsert: true, new: true }
    );

    logger.info(`Preferences updated for user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Preferences updated',
      data: {
        preferences,
      },
    });
  })
);

/**
 * @route   GET /api/v1/personality/recommendations
 * @desc    Get personalized recommendations
 * @access  Private
 */
router.get(
  '/recommendations',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userResult = await pgPool.query(
      'SELECT personality_type FROM users WHERE id = $1',
      [req.user!.id]
    );

    const personalityType = userResult.rows[0]?.personality_type;

    if (!personalityType) {
      throw new ApplicationError('Complete personality assessment first', 400);
    }

    // Get recommended quests
    const recommendedQuests = await pgPool.query(
      `SELECT * FROM quests
       WHERE is_active = true
       AND (personality_match = $1 OR personality_match = 'any')
       AND NOT EXISTS (
         SELECT 1 FROM user_quest_progress
         WHERE user_id = $2 AND quest_id = quests.id AND status = 'completed'
       )
       ORDER BY
         CASE WHEN personality_match = $1 THEN 1 ELSE 2 END,
         created_at DESC
       LIMIT 10`,
      [personalityType, req.user!.id]
    );

    // Get recommended AR objects
    const recommendedObjects = await pgPool.query(
      `SELECT * FROM ar_objects
       WHERE is_available = true
       AND NOT EXISTS (
         SELECT 1 FROM user_inventory
         WHERE user_id = $1 AND ar_object_id = ar_objects.id
       )
       ORDER BY created_at DESC
       LIMIT 10`,
      [req.user!.id]
    );

    // Get suggested friends
    const suggestedFriends = await pgPool.query(
      `SELECT DISTINCT u.id, u.username, u.display_name, u.avatar_url, u.level
       FROM users u
       WHERE u.personality_type = $1
       AND u.id != $2
       AND u.is_active = true
       AND NOT EXISTS (
         SELECT 1 FROM social_connections
         WHERE (user_id = $2 AND friend_id = u.id)
         OR (user_id = u.id AND friend_id = $2)
       )
       ORDER BY u.level DESC
       LIMIT 10`,
      [personalityType, req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        quests: recommendedQuests.rows,
        arObjects: recommendedObjects.rows,
        friends: suggestedFriends.rows,
      },
    });
  })
);

export default router;
