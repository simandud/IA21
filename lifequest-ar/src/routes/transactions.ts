import express, { Response } from 'express';
import Stripe from 'stripe';
import { pgPool } from '../config/database';
import { ApplicationError, asyncHandler } from '../middleware/errorHandler';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validatePaginationParams } from '../utils/validation';
import { logger } from '../utils/logger';

const router = express.Router();

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '', {
  apiVersion: '2023-10-16',
});

/**
 * @route   GET /api/v1/transactions
 * @desc    Get user transaction history
 * @access  Private
 */
router.get(
  '/',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { page, limit } = validatePaginationParams(req.query.page, req.query.limit);
    const offset = (page - 1) * limit;

    const result = await pgPool.query(
      `SELECT * FROM transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user!.id, limit, offset]
    );

    const countResult = await pgPool.query(
      'SELECT COUNT(*) FROM transactions WHERE user_id = $1',
      [req.user!.id]
    );

    res.json({
      status: 'success',
      data: {
        transactions: result.rows,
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
 * @route   POST /api/v1/transactions/payment-intent
 * @desc    Create Stripe payment intent
 * @access  Private
 */
router.post(
  '/payment-intent',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { amount, currency = 'USD', itemType, itemId } = req.body;

    if (!amount || amount <= 0) {
      throw new ApplicationError('Invalid amount', 400);
    }

    // Create Stripe payment intent
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // Convert to cents
      currency: currency.toLowerCase(),
      metadata: {
        userId: req.user!.id,
        itemType,
        itemId,
      },
    });

    // Create pending transaction
    await pgPool.query(
      `INSERT INTO transactions (
        user_id, transaction_type, item_type, item_id,
        amount, currency, payment_provider, payment_provider_id, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        req.user!.id,
        'purchase',
        itemType,
        itemId,
        amount,
        currency,
        'stripe',
        paymentIntent.id,
        'pending',
      ]
    );

    logger.info(`Payment intent created: ${paymentIntent.id} for user ${req.user!.id}`);

    res.json({
      status: 'success',
      data: {
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
      },
    });
  })
);

/**
 * @route   POST /api/v1/transactions/webhook
 * @desc    Handle Stripe webhooks
 * @access  Public (but verified)
 */
router.post(
  '/webhook',
  express.raw({ type: 'application/json' }),
  asyncHandler(async (req: any, res: Response) => {
    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!webhookSecret) {
      throw new ApplicationError('Webhook secret not configured', 500);
    }

    let event;

    try {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err: any) {
      logger.error('Webhook signature verification failed:', err.message);
      throw new ApplicationError('Webhook signature verification failed', 400);
    }

    // Handle the event
    switch (event.type) {
      case 'payment_intent.succeeded':
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        await handlePaymentSuccess(paymentIntent);
        break;

      case 'payment_intent.payment_failed':
        const failedPayment = event.data.object as Stripe.PaymentIntent;
        await handlePaymentFailure(failedPayment);
        break;

      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionUpdate(subscription);
        break;

      case 'customer.subscription.deleted':
        const deletedSubscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionCancellation(deletedSubscription);
        break;

      default:
        logger.info(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  })
);

/**
 * @route   POST /api/v1/transactions/subscribe
 * @desc    Subscribe to premium
 * @access  Private
 */
router.post(
  '/subscribe',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { plan, paymentMethodId } = req.body;

    // Get or create Stripe customer
    let customerId = await getStripeCustomerId(req.user!.id, req.user!.email);

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: req.user!.email,
        metadata: {
          userId: req.user!.id,
        },
      });
      customerId = customer.id;

      // Save customer ID
      await pgPool.query('UPDATE users SET stripe_customer_id = $1 WHERE id = $2', [
        customerId,
        req.user!.id,
      ]);
    }

    // Attach payment method
    await stripe.paymentMethods.attach(paymentMethodId, {
      customer: customerId,
    });

    // Set as default payment method
    await stripe.customers.update(customerId, {
      invoice_settings: {
        default_payment_method: paymentMethodId,
      },
    });

    // Get price based on plan
    const priceId = getPriceId(plan);

    // Create subscription
    const subscription = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      expand: ['latest_invoice.payment_intent'],
    });

    // Update user premium status
    const expiresAt = new Date(subscription.current_period_end * 1000);

    await pgPool.query(
      'UPDATE users SET premium_status = true, premium_expires_at = $1 WHERE id = $2',
      [expiresAt, req.user!.id]
    );

    // Create transaction record
    await pgPool.query(
      `INSERT INTO transactions (
        user_id, transaction_type, item_type,
        amount, currency, payment_provider, payment_provider_id, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        req.user!.id,
        'subscription',
        'premium_subscription',
        parseFloat(process.env.PREMIUM_SUBSCRIPTION_PRICE || '9.99'),
        'USD',
        'stripe',
        subscription.id,
        'completed',
      ]
    );

    logger.info(`Premium subscription created for user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Premium subscription activated',
      data: {
        subscription: {
          id: subscription.id,
          status: subscription.status,
          currentPeriodEnd: expiresAt,
        },
      },
    });
  })
);

/**
 * @route   DELETE /api/v1/transactions/subscription
 * @desc    Cancel premium subscription
 * @access  Private
 */
router.delete(
  '/subscription',
  authenticate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const customerId = await getStripeCustomerId(req.user!.id, req.user!.email);

    if (!customerId) {
      throw new ApplicationError('No active subscription found', 404);
    }

    // Get active subscriptions
    const subscriptions = await stripe.subscriptions.list({
      customer: customerId,
      status: 'active',
    });

    if (subscriptions.data.length === 0) {
      throw new ApplicationError('No active subscription found', 404);
    }

    // Cancel subscription at period end
    const subscription = await stripe.subscriptions.update(subscriptions.data[0].id, {
      cancel_at_period_end: true,
    });

    logger.info(`Premium subscription cancelled for user ${req.user!.id}`);

    res.json({
      status: 'success',
      message: 'Subscription will be cancelled at period end',
      data: {
        cancelsAt: new Date(subscription.current_period_end * 1000),
      },
    });
  })
);

// Helper functions

async function getStripeCustomerId(userId: string, email: string): Promise<string | null> {
  const result = await pgPool.query('SELECT stripe_customer_id FROM users WHERE id = $1', [
    userId,
  ]);

  return result.rows[0]?.stripe_customer_id || null;
}

function getPriceId(plan: string): string {
  // In production, store these in environment variables
  const priceIds: Record<string, string> = {
    monthly: 'price_monthly_id',
    yearly: 'price_yearly_id',
  };

  return priceIds[plan] || priceIds.monthly;
}

async function handlePaymentSuccess(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  try {
    await pgPool.query(
      `UPDATE transactions
       SET status = 'completed', completed_at = CURRENT_TIMESTAMP
       WHERE payment_provider_id = $1`,
      [paymentIntent.id]
    );

    logger.info(`Payment succeeded: ${paymentIntent.id}`);
  } catch (error) {
    logger.error('Error handling payment success:', error);
  }
}

async function handlePaymentFailure(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  try {
    await pgPool.query(
      `UPDATE transactions
       SET status = 'failed'
       WHERE payment_provider_id = $1`,
      [paymentIntent.id]
    );

    logger.info(`Payment failed: ${paymentIntent.id}`);
  } catch (error) {
    logger.error('Error handling payment failure:', error);
  }
}

async function handleSubscriptionUpdate(subscription: Stripe.Subscription): Promise<void> {
  try {
    const customerId = subscription.customer as string;
    const expiresAt = new Date(subscription.current_period_end * 1000);

    await pgPool.query(
      `UPDATE users
       SET premium_status = true, premium_expires_at = $1
       WHERE stripe_customer_id = $2`,
      [expiresAt, customerId]
    );

    logger.info(`Subscription updated: ${subscription.id}`);
  } catch (error) {
    logger.error('Error handling subscription update:', error);
  }
}

async function handleSubscriptionCancellation(subscription: Stripe.Subscription): Promise<void> {
  try {
    const customerId = subscription.customer as string;

    await pgPool.query(
      `UPDATE users
       SET premium_status = false, premium_expires_at = NULL
       WHERE stripe_customer_id = $1`,
      [customerId]
    );

    logger.info(`Subscription cancelled: ${subscription.id}`);
  } catch (error) {
    logger.error('Error handling subscription cancellation:', error);
  }
}

export default router;
