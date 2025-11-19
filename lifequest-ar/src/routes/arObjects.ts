import express, { Response } from 'express';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest, requirePremium } from '../middleware/auth';
import { validatePaginationParams } from '../utils/validation';
import { logger } from '../utils/logger';

const router = express.Router();

/**
 * @route   GET /api/v1/ar-objects
 * @desc    Get available AR objects
 * @access  Public
 */
router.get(
  '/',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { category, rarity, isPremium, page, limit } = req.query;
    const pagination = validatePaginationParams(page, limit);
    const offset = (pagination.page - 1) * pagination.limit;

    let query = `SELECT * FROM ar_objects WHERE is_available = true`;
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

    if (isPremium !== undefined) {
      query += ` AND is_premium = $${paramIndex++}`;
      params.push(isPremium === 'true');
    }

    query += ` ORDER BY created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
    params.push(pagination.limit, offset);

    const result = await pgPool.query(query, params);

    // Get total count
    let countQuery = `SELECT COUNT(*) FROM ar_objects WHERE is_available = true`;
    const countParams: any[] = [];
    let countParamIndex = 1;

    if (category) {
      countQuery += ` AND category = $${countParamIndex++}`;
      countParams.push(category);
    }

    if (rarity) {
      countQuery += ` AND rarity = $${countParamIndex++}`;
      countParams.push(rarity);
    }

    if (isPremium !== undefined) {
      countQuery += ` AND is_premium = $${countParamIndex++}`;
      countParams.push(isPremium === 'true');
    }

    const countResult = await pgPool.query(countQuery, countParams);

    res.json({
      status: 'success',
      data: {
        arObjects: result.rows,
        pagination: {
          page: pagination.page,
          limit: pagination.limit,
          total: parseInt(countResult.rows[0].count),
        },
      },
    });
  })
);

/**
 * @route   GET /api/v1/ar-objects/:id
 * @desc    Get AR object details
 * @access  Public
 */
router.get(
  '/:id',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    const result = await pgPool.query(
      'SELECT * FROM ar_objects WHERE id = $1 AND is_available = true',
      [id]
    );

    if (result.rows.length === 0) {
      throw new ApplicationError('AR object not found', 404);
    }

    res.json({
      status: 'success',
      data: {
        arObject: result.rows[0],
      },
    });
  })
);

/**
 * @route   GET /api/v1/ar-objects/inventory
 * @desc    Get user's AR object inventory
 * @access  Private
 */
router.get(
  '/inventory',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        ui.*,
        ao.name,
        ao.description,
        ao.category,
        ao.rarity,
        ao.model_url,
        ao.texture_url,
        ao.thumbnail_url
       FROM user_inventory ui
       JOIN ar_objects ao ON ao.id = ui.ar_object_id
       WHERE ui.user_id = $1
       ORDER BY ui.acquired_at DESC`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        inventory: result.rows,
      },
    });
  })
);

/**
 * @route   POST /api/v1/ar-objects/:id/purchase
 * @desc    Purchase AR object
 * @access  Private
 */
router.post(
  '/:id/purchase',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { paymentMethod } = req.body;

    // Get AR object details
    const objectResult = await pgPool.query(
      'SELECT * FROM ar_objects WHERE id = $1 AND is_available = true',
      [id]
    );

    if (objectResult.rows.length === 0) {
      throw new ApplicationError('AR object not found', 404);
    }

    const arObject = objectResult.rows[0];

    // Check if premium required
    if (arObject.is_premium) {
      const userResult = await pgPool.query(
        'SELECT premium_status FROM users WHERE id = $1',
        [req.user!.id]
      );

      if (!userResult.rows[0].premium_status) {
        throw new ApplicationError('Premium subscription required', 403);
      }
    }

    // Check if limited quantity and available
    if (arObject.limited_quantity && arObject.sold_quantity >= arObject.limited_quantity) {
      throw new ApplicationError('AR object sold out', 400);
    }

    // Check if user already owns this
    const inventoryCheck = await pgPool.query(
      'SELECT * FROM user_inventory WHERE user_id = $1 AND ar_object_id = $2',
      [req.user!.id, id]
    );

    if (inventoryCheck.rows.length > 0) {
      throw new ApplicationError('You already own this item', 400);
    }

    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Create transaction record
      const transactionResult = await client.query(
        `INSERT INTO transactions (
          user_id, transaction_type, item_type, item_id,
          amount, payment_method, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [req.user!.id, 'purchase', 'ar_object', id, arObject.price, paymentMethod, 'completed']
      );

      // Add to user inventory
      await client.query(
        `INSERT INTO user_inventory (
          user_id, ar_object_id, acquisition_method
        ) VALUES ($1, $2, $3)`,
        [req.user!.id, id, 'purchase']
      );

      // Update sold quantity
      if (arObject.limited_quantity) {
        await client.query(
          'UPDATE ar_objects SET sold_quantity = sold_quantity + 1 WHERE id = $1',
          [id]
        );
      }

      // Update user total spent
      await client.query(
        'UPDATE users SET total_spent = total_spent + $1 WHERE id = $2',
        [arObject.price, req.user!.id]
      );

      await client.query('COMMIT');

      logger.info(`AR object purchased: ${id} by user ${req.user!.id}`);

      res.json({
        status: 'success',
        message: 'AR object purchased successfully',
        data: {
          transaction: transactionResult.rows[0],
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
 * @route   POST /api/v1/ar-objects/:id/equip
 * @desc    Equip AR object
 * @access  Private
 */
router.post(
  '/:id/equip',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    // Check if user owns this object
    const inventoryResult = await pgPool.query(
      'SELECT * FROM user_inventory WHERE user_id = $1 AND ar_object_id = $2',
      [req.user!.id, id]
    );

    if (inventoryResult.rows.length === 0) {
      throw new ApplicationError('You do not own this item', 403);
    }

    // Get object category
    const objectResult = await pgPool.query('SELECT category FROM ar_objects WHERE id = $1', [
      id,
    ]);

    const category = objectResult.rows[0].category;

    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Unequip all items in same category
      await client.query(
        `UPDATE user_inventory ui
         SET is_equipped = false
         FROM ar_objects ao
         WHERE ui.ar_object_id = ao.id
         AND ui.user_id = $1
         AND ao.category = $2`,
        [req.user!.id, category]
      );

      // Equip this item
      await client.query(
        'UPDATE user_inventory SET is_equipped = true WHERE user_id = $1 AND ar_object_id = $2',
        [req.user!.id, id]
      );

      await client.query('COMMIT');

      logger.info(`AR object equipped: ${id} by user ${req.user!.id}`);

      res.json({
        status: 'success',
        message: 'AR object equipped successfully',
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
 * @route   GET /api/v1/ar-objects/equipped/all
 * @desc    Get all equipped AR objects
 * @access  Private
 */
router.get(
  '/equipped/all',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await pgPool.query(
      `SELECT
        ui.*,
        ao.*
       FROM user_inventory ui
       JOIN ar_objects ao ON ao.id = ui.ar_object_id
       WHERE ui.user_id = $1 AND ui.is_equipped = true`,
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        equippedObjects: result.rows,
      },
    });
  })
);

export default router;
