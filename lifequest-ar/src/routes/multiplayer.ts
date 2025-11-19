import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/multiplayer/sessions/nearby
 * @desc    Get nearby multiplayer sessions
 * @access  Private
 */
router.get(
  '/sessions/nearby',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { latitude, longitude, radius = 500 } = req.query;

    if (!latitude || !longitude) {
      throw new ApplicationError('Location is required', 400);
    }

    const lat = parseFloat(latitude as string);
    const lon = parseFloat(longitude as string);
    const radiusMeters = parseInt(radius as string);

    const result = await pgPool.query(
      `SELECT
        ms.*,
        u.username as host_username,
        u.display_name as host_display_name,
        ST_Distance(
          ms.location::geography,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
        ) as distance
       FROM multiplayer_sessions ms
       JOIN users u ON u.id = ms.created_by
       WHERE ms.status IN ('waiting', 'in_progress')
       AND ms.current_players < ms.max_players
       AND ST_DWithin(
         ms.location::geography,
         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
         $3
       )
       ORDER BY distance ASC
       LIMIT 20`,
      [lon, lat, radiusMeters]
    );

    res.json({
      status: 'success',
      data: {
        sessions: result.rows,
      },
    });
  })
);

/**
 * @route   POST /api/v1/multiplayer/sessions
 * @desc    Create multiplayer session
 * @access  Private
 */
router.post(
  '/sessions',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { sessionName, sessionType, questId, maxPlayers, latitude, longitude } = req.body;

    if (!sessionName || !sessionType || !latitude || !longitude) {
      throw new ApplicationError('Required fields missing', 400);
    }

    const sessionId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO multiplayer_sessions (
        id, session_name, session_type, quest_id, max_players,
        current_players, status, location, created_by
      ) VALUES ($1, $2, $3, $4, $5, 1, 'waiting', ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, $8)
      RETURNING *`,
      [sessionId, sessionName, sessionType, questId, maxPlayers, longitude, latitude, req.user!.id]
    );

    // Add creator as participant
    await pgPool.query(
      `INSERT INTO multiplayer_participants (session_id, user_id, role)
       VALUES ($1, $2, 'host')`,
      [sessionId, req.user!.id]
    );

    logger.info(`Multiplayer session created: ${sessionId} by ${req.user!.id}`);

    res.status(201).json({
      status: 'success',
      message: 'Session created',
      data: {
        session: result.rows[0],
      },
    });
  })
);

/**
 * @route   GET /api/v1/multiplayer/sessions/:id
 * @desc    Get session details
 * @access  Private
 */
router.get(
  '/sessions/:id',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const sessionResult = await pgPool.query(
      'SELECT * FROM multiplayer_sessions WHERE id = $1',
      [id]
    );

    if (sessionResult.rows.length === 0) {
      throw new ApplicationError('Session not found', 404);
    }

    const session = sessionResult.rows[0];

    // Get participants
    const participantsResult = await pgPool.query(
      `SELECT
        mp.*,
        u.username, u.display_name, u.avatar_url, u.level
       FROM multiplayer_participants mp
       JOIN users u ON u.id = mp.user_id
       WHERE mp.session_id = $1 AND mp.left_at IS NULL
       ORDER BY mp.joined_at ASC`,
      [id]
    );

    res.json({
      status: 'success',
      data: {
        session: {
          ...session,
          participants: participantsResult.rows,
        },
      },
    });
  })
);

/**
 * @route   POST /api/v1/multiplayer/sessions/:id/join
 * @desc    Join multiplayer session
 * @access  Private
 */
router.post(
  '/sessions/:id/join',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const sessionResult = await pgPool.query(
      'SELECT * FROM multiplayer_sessions WHERE id = $1',
      [id]
    );

    if (sessionResult.rows.length === 0) {
      throw new ApplicationError('Session not found', 404);
    }

    const session = sessionResult.rows[0];

    // Check if session is full
    if (session.current_players >= session.max_players) {
      throw new ApplicationError('Session is full', 400);
    }

    // Check if session is waiting
    if (session.status !== 'waiting') {
      throw new ApplicationError('Session already started', 400);
    }

    // Check if already in session
    const existingParticipant = await pgPool.query(
      'SELECT * FROM multiplayer_participants WHERE session_id = $1 AND user_id = $2 AND left_at IS NULL',
      [id, req.user!.id]
    );

    if (existingParticipant.rows.length > 0) {
      throw new ApplicationError('Already in session', 400);
    }

    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Add participant
      const participantId = uuidv4();
      await client.query(
        `INSERT INTO multiplayer_participants (id, session_id, user_id, role)
         VALUES ($1, $2, $3, 'participant')`,
        [participantId, id, req.user!.id]
      );

      // Update player count
      await client.query(
        `UPDATE multiplayer_sessions
         SET current_players = current_players + 1
         WHERE id = $1`,
        [id]
      );

      await client.query('COMMIT');

      logger.info(`User ${req.user!.id} joined session ${id}`);

      res.json({
        status: 'success',
        message: 'Joined session',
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
 * @route   POST /api/v1/multiplayer/sessions/:id/leave
 * @desc    Leave multiplayer session
 * @access  Private
 */
router.post(
  '/sessions/:id/leave',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Update participant
      await client.query(
        `UPDATE multiplayer_participants
         SET left_at = CURRENT_TIMESTAMP
         WHERE session_id = $1 AND user_id = $2`,
        [id, req.user!.id]
      );

      // Update player count
      await client.query(
        `UPDATE multiplayer_sessions
         SET current_players = current_players - 1
         WHERE id = $1`,
        [id]
      );

      await client.query('COMMIT');

      logger.info(`User ${req.user!.id} left session ${id}`);

      res.json({
        status: 'success',
        message: 'Left session',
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
 * @route   POST /api/v1/multiplayer/sessions/:id/start
 * @desc    Start multiplayer session
 * @access  Private
 */
router.post(
  '/sessions/:id/start',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const sessionResult = await pgPool.query(
      'SELECT * FROM multiplayer_sessions WHERE id = $1 AND created_by = $2',
      [id, req.user!.id]
    );

    if (sessionResult.rows.length === 0) {
      throw new ApplicationError('Session not found or not authorized', 404);
    }

    const session = sessionResult.rows[0];

    if (session.status !== 'waiting') {
      throw new ApplicationError('Session already started', 400);
    }

    // Start session
    await pgPool.query(
      `UPDATE multiplayer_sessions
       SET status = 'in_progress', started_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [id]
    );

    logger.info(`Session ${id} started by ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Session started',
    });
  })
);

/**
 * @route   POST /api/v1/multiplayer/sessions/:id/complete
 * @desc    Complete multiplayer session
 * @access  Private
 */
router.post(
  '/sessions/:id/complete',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { participantScores } = req.body;

    const sessionResult = await pgPool.query(
      'SELECT * FROM multiplayer_sessions WHERE id = $1 AND created_by = $2',
      [id, req.user!.id]
    );

    if (sessionResult.rows.length === 0) {
      throw new ApplicationError('Session not found or not authorized', 404);
    }

    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Update session
      await client.query(
        `UPDATE multiplayer_sessions
         SET status = 'completed', ended_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [id]
      );

      // Update participant scores
      if (participantScores) {
        for (const score of participantScores) {
          await client.query(
            `UPDATE multiplayer_participants
             SET performance_score = $1
             WHERE session_id = $2 AND user_id = $3`,
            [score.score, id, score.userId]
          );
        }
      }

      await client.query('COMMIT');

      logger.info(`Session ${id} completed`);

      res.json({
        status: 'success',
        message: 'Session completed',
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
 * @route   GET /api/v1/multiplayer/history
 * @desc    Get user's multiplayer history
 * @access  Private
 */
router.get(
  '/history',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        ms.*,
        mp.joined_at, mp.left_at, mp.performance_score
       FROM multiplayer_participants mp
       JOIN multiplayer_sessions ms ON ms.id = mp.session_id
       WHERE mp.user_id = $1
       ORDER BY mp.joined_at DESC
       LIMIT 50`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        sessions: result.rows,
      },
    });
  })
);

export default router;
