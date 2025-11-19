import express, { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest, requireAdmin } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/brand-partnerships
 * @desc    Get active brand partnerships
 * @access  Public
 */
router.get(
  '/',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        id, brand_name, logo_url, brand_color, status
       FROM brand_partnerships
       WHERE status = 'active'
       AND (contract_end_date IS NULL OR contract_end_date >= CURRENT_DATE)
       ORDER BY created_at DESC`
    );

    res.json({
      status: 'success',
      data: {
        partnerships: result.rows,
      },
    });
  })
);

/**
 * @route   GET /api/v1/brand-partnerships/:id
 * @desc    Get brand partnership details
 * @access  Private (Admin)
 */
router.get(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const result = await pgPool.query('SELECT * FROM brand_partnerships WHERE id = $1', [id]);

    if (result.rows.length === 0) {
      throw new ApplicationError('Partnership not found', 404);
    }

    res.json({
      status: 'success',
      data: {
        partnership: result.rows[0],
      },
    });
  })
);

/**
 * @route   POST /api/v1/brand-partnerships
 * @desc    Create brand partnership
 * @access  Admin
 */
router.post(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const {
      brandName,
      contactEmail,
      contractStartDate,
      contractEndDate,
      commissionRate,
      logoUrl,
      brandColor,
      campaignObjectives,
      targetAudience,
    } = req.body;

    if (!brandName) {
      throw new ApplicationError('Brand name is required', 400);
    }

    const partnershipId = uuidv4();

    const result = await pgPool.query(
      `INSERT INTO brand_partnerships (
        id, brand_name, contact_email, contract_start_date,
        contract_end_date, commission_rate, logo_url, brand_color,
        campaign_objectives, target_audience, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active') RETURNING *`,
      [
        partnershipId,
        brandName,
        contactEmail,
        contractStartDate,
        contractEndDate,
        commissionRate || 0.15,
        logoUrl,
        brandColor,
        JSON.stringify(campaignObjectives),
        JSON.stringify(targetAudience),
      ]
    );

    logger.info(`Brand partnership created: ${partnershipId}`);

    res.status(201).json({
      status: 'success',
      message: 'Partnership created',
      data: {
        partnership: result.rows[0],
      },
    });
  })
);

/**
 * @route   PUT /api/v1/brand-partnerships/:id
 * @desc    Update brand partnership
 * @access  Admin
 */
router.put(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const updates = req.body;

    const allowedFields = [
      'brand_name',
      'contact_email',
      'contract_end_date',
      'commission_rate',
      'logo_url',
      'brand_color',
      'campaign_objectives',
      'target_audience',
      'status',
    ];

    const updateFields: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    for (const field of allowedFields) {
      if (field in updates) {
        updateFields.push(`${field} = $${paramIndex++}`);
        values.push(updates[field]);
      }
    }

    if (updateFields.length === 0) {
      throw new ApplicationError('No fields to update', 400);
    }

    updateFields.push('updated_at = CURRENT_TIMESTAMP');
    values.push(id);

    await pgPool.query(
      `UPDATE brand_partnerships SET ${updateFields.join(', ')} WHERE id = $${paramIndex}`,
      values
    );

    logger.info(`Brand partnership updated: ${id}`);

    res.json({
      status: 'success',
      message: 'Partnership updated',
    });
  })
);

/**
 * @route   GET /api/v1/brand-partnerships/:id/quests
 * @desc    Get brand's sponsored quests
 * @access  Public
 */
router.get(
  '/:id/quests',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const result = await pgPool.query(
      `SELECT * FROM quests
       WHERE brand_partnership_id = $1
       AND is_active = true
       ORDER BY created_at DESC`,
      [id]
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
 * @route   GET /api/v1/brand-partnerships/:id/analytics
 * @desc    Get brand partnership analytics
 * @access  Admin
 */
router.get(
  '/:id/analytics',
  authenticate,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    // Get quest performance
    const questAnalytics = await pgPool.query(
      `SELECT
        q.id, q.title,
        COUNT(DISTINCT uqp.user_id) as unique_players,
        COUNT(CASE WHEN uqp.status = 'completed' THEN 1 END) as completions,
        AVG(uqp.rating) as avg_rating
       FROM quests q
       LEFT JOIN user_quest_progress uqp ON q.id = uqp.quest_id
       WHERE q.brand_partnership_id = $1
       GROUP BY q.id`,
      [id]
    );

    // Get revenue generated
    const revenueResult = await pgPool.query(
      `SELECT
        SUM(amount) as total_revenue,
        COUNT(*) as transaction_count
       FROM transactions
       WHERE status = 'completed'
       AND item_id IN (
         SELECT id FROM quests WHERE brand_partnership_id = $1
       )`,
      [id]
    );

    // Update partnership totals
    const revenue = parseFloat(revenueResult.rows[0].total_revenue || 0);
    const impressions = questAnalytics.rows.reduce((sum, q) => sum + parseInt(q.unique_players || 0), 0);
    const engagements = questAnalytics.rows.reduce((sum, q) => sum + parseInt(q.completions || 0), 0);

    await pgPool.query(
      `UPDATE brand_partnerships
       SET total_revenue = $1,
           total_impressions = $2,
           total_engagements = $3
       WHERE id = $4`,
      [revenue, impressions, engagements, id]
    );

    res.json({
      status: 'success',
      data: {
        quests: questAnalytics.rows,
        summary: {
          totalRevenue: revenue,
          totalImpressions: impressions,
          totalEngagements: engagements,
          transactionCount: parseInt(revenueResult.rows[0].transaction_count || 0),
        },
      },
    });
  })
);

/**
 * @route   POST /api/v1/brand-partnerships/:id/track-impression
 * @desc    Track brand impression
 * @access  Private
 */
router.post(
  '/:id/track-impression',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { questId, interactionType } = req.body;

    // Increment impressions
    await pgPool.query(
      'UPDATE brand_partnerships SET total_impressions = total_impressions + 1 WHERE id = $1',
      [id]
    );

    // Track in analytics
    await pgPool.query(
      `INSERT INTO analytics_events (
        user_id, event_type, event_name, properties
      ) VALUES ($1, 'brand_partnership', 'impression', $2)`,
      [
        req.user!.id,
        JSON.stringify({
          brandPartnershipId: id,
          questId,
          interactionType,
        }),
      ]
    );

    res.json({
      status: 'success',
      message: 'Impression tracked',
    });
  })
);

export default router;
