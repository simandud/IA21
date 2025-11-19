import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import GameSession from '../models/mongodb/GameSession';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   POST /api/v1/analytics/events
 * @desc    Track analytics event
 * @access  Private
 */
router.post(
  '/events',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const {
      eventType,
      eventName,
      properties,
      sessionId,
      deviceType,
      os,
      appVersion,
      location,
    } = req.body;

    if (!eventType || !eventName) {
      throw new ApplicationError('Event type and name are required', 400);
    }

    const eventId = uuidv4();

    await pgPool.query(
      `INSERT INTO analytics_events (
        id, user_id, event_type, event_name, properties,
        session_id, device_type, os, app_version,
        location
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
        ${location ? `ST_SetSRID(ST_MakePoint($10, $11), 4326)::geography` : 'NULL'}
      )`,
      location
        ? [
            eventId,
            req.user!.id,
            eventType,
            eventName,
            JSON.stringify(properties),
            sessionId,
            deviceType,
            os,
            appVersion,
            location.longitude,
            location.latitude,
          ]
        : [
            eventId,
            req.user!.id,
            eventType,
            eventName,
            JSON.stringify(properties),
            sessionId,
            deviceType,
            os,
            appVersion,
          ]
    );

    res.json({
      status: 'success',
      message: 'Event tracked',
    });
  })
);

/**
 * @route   POST /api/v1/analytics/sessions
 * @desc    Submit game session data
 * @access  Private
 */
router.post(
  '/sessions',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const sessionData = req.body;

    if (!sessionData.sessionId) {
      throw new ApplicationError('Session ID is required', 400);
    }

    // Save to MongoDB
    const session = new GameSession({
      userId: req.user!.id,
      sessionId: sessionData.sessionId,
      deviceInfo: sessionData.deviceInfo,
      startTime: sessionData.startTime,
      endTime: sessionData.endTime,
      duration: sessionData.duration,
      currentLocation: sessionData.currentLocation,
      locationHistory: sessionData.locationHistory || [],
      activeQuests: sessionData.activeQuests || [],
      visitedLocations: sessionData.visitedLocations || [],
      arInteractions: sessionData.arInteractions || [],
      performance: sessionData.performance || {},
      achievements: sessionData.achievements || [],
      itemsCollected: sessionData.itemsCollected || [],
      socialInteractions: sessionData.socialInteractions || [],
      monetizationEvents: sessionData.monetizationEvents || [],
    });

    await session.save();

    logger.info(`Game session saved: ${sessionData.sessionId}`);

    res.json({
      status: 'success',
      message: 'Session data saved',
    });
  })
);

/**
 * @route   GET /api/v1/analytics/dashboard
 * @desc    Get user analytics dashboard
 * @access  Private
 */
router.get(
  '/dashboard',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user!.id;

    // Get basic stats
    const stats = await getUserStats(userId);

    // Get activity trends
    const trends = await getActivityTrends(userId);

    // Get top quests
    const topQuests = await getTopQuests(userId);

    // Get recent sessions
    const recentSessions = await GameSession.find({ userId })
      .sort({ startTime: -1 })
      .limit(10)
      .select('sessionId startTime endTime duration')
      .lean();

    res.json({
      status: 'success',
      data: {
        stats,
        trends,
        topQuests,
        recentSessions,
      },
    });
  })
);

/**
 * @route   GET /api/v1/analytics/events/aggregate
 * @desc    Get aggregated event analytics
 * @access  Private
 */
router.get(
  '/events/aggregate',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { startDate, endDate, eventType } = req.query;

    let query = `
      SELECT
        event_name,
        event_type,
        COUNT(*) as count,
        DATE_TRUNC('day', created_at) as date
      FROM analytics_events
      WHERE user_id = $1
    `;

    const params: any[] = [req.user!.id];
    let paramIndex = 2;

    if (startDate) {
      query += ` AND created_at >= $${paramIndex++}`;
      params.push(startDate);
    }

    if (endDate) {
      query += ` AND created_at <= $${paramIndex++}`;
      params.push(endDate);
    }

    if (eventType) {
      query += ` AND event_type = $${paramIndex++}`;
      params.push(eventType);
    }

    query += ` GROUP BY event_name, event_type, DATE_TRUNC('day', created_at) ORDER BY date DESC`;

    const result = await pgPool.query(query, params);

    res.json({
      status: 'success',
      data: {
        events: result.rows,
      },
    });
  })
);

/**
 * @route   GET /api/v1/analytics/heatmap
 * @desc    Get location heatmap data
 * @access  Private
 */
router.get(
  '/heatmap',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const sessions = await GameSession.find({ userId: req.user!.id })
      .select('locationHistory')
      .lean();

    const heatmapData: Array<{ lat: number; lng: number; intensity: number }> = [];
    const locationCounts = new Map<string, number>();

    for (const session of sessions) {
      if (!session.locationHistory) continue;

      for (const loc of session.locationHistory) {
        const lat = loc.location.coordinates[1];
        const lng = loc.location.coordinates[0];
        const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;

        locationCounts.set(key, (locationCounts.get(key) || 0) + 1);
      }
    }

    const maxCount = Math.max(...Array.from(locationCounts.values()));

    for (const [key, count] of locationCounts.entries()) {
      const [lat, lng] = key.split(',').map(parseFloat);
      heatmapData.push({
        lat,
        lng,
        intensity: count / maxCount,
      });
    }

    res.json({
      status: 'success',
      data: {
        heatmap: heatmapData,
      },
    });
  })
);

// Helper functions

async function getUserStats(userId: string): Promise<any> {
  const result = await pgPool.query(
    `SELECT
      COUNT(DISTINCT ae.id) as total_events,
      COUNT(DISTINCT ae.session_id) as total_sessions,
      COUNT(DISTINCT DATE(ae.created_at)) as active_days
     FROM analytics_events ae
     WHERE ae.user_id = $1`,
    [userId]
  );

  return result.rows[0];
}

async function getActivityTrends(userId: string): Promise<any[]> {
  const result = await pgPool.query(
    `SELECT
      DATE_TRUNC('day', created_at) as date,
      COUNT(*) as event_count,
      COUNT(DISTINCT session_id) as session_count
     FROM analytics_events
     WHERE user_id = $1
     AND created_at >= NOW() - INTERVAL '30 days'
     GROUP BY DATE_TRUNC('day', created_at)
     ORDER BY date ASC`,
    [userId]
  );

  return result.rows;
}

async function getTopQuests(userId: string): Promise<any[]> {
  const result = await pgPool.query(
    `SELECT
      q.id, q.title, q.quest_type,
      COUNT(uqp.id) as completion_count,
      AVG(uqp.completion_time_seconds) as avg_completion_time
     FROM user_quest_progress uqp
     JOIN quests q ON q.id = uqp.quest_id
     WHERE uqp.user_id = $1 AND uqp.status = 'completed'
     GROUP BY q.id
     ORDER BY completion_count DESC
     LIMIT 10`,
    [userId]
  );

  return result.rows;
}

export default router;
