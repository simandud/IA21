import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import dotenv from 'dotenv';
import { Server as SocketIOServer } from 'socket.io';
import { createServer } from 'http';
import { pgPool, connectMongoDB, connectRedis, closeConnections } from './config/database';
import { logger } from './utils/logger';
import { errorHandler } from './middleware/errorHandler';
import { rateLimiter } from './middleware/rateLimiter';

// Import routes
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import questRoutes from './routes/quests';
import arObjectRoutes from './routes/arObjects';
import transactionRoutes from './routes/transactions';
import achievementRoutes from './routes/achievements';
import leaderboardRoutes from './routes/leaderboards';
import socialRoutes from './routes/social';
import multiplayerRoutes from './routes/multiplayer';
import analyticsRoutes from './routes/analytics';
import brandPartnershipRoutes from './routes/brandPartnerships';
import adminRoutes from './routes/admin';
import personalityRoutes from './routes/personality';

// Import WebSocket handlers
import { initializeWebSocket } from './websocket/handler';

// Load environment variables
dotenv.config();

// Create Express application
const app: Application = express();
const httpServer = createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: process.env.CORS_ORIGIN?.split(',') || '*',
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", 'wss:', 'https:'],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'", 'https:'],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

app.use(cors({
  origin: process.env.CORS_ORIGIN?.split(',') || '*',
  credentials: true,
}));

app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Logging
app.use(morgan('combined', {
  stream: {
    write: (message: string) => logger.info(message.trim()),
  },
}));

// Rate limiting
app.use('/api/', rateLimiter);

// Health check endpoint
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV,
  });
});

// API version endpoint
app.get('/api', (req: Request, res: Response) => {
  res.json({
    name: 'LifeQuest AR API',
    version: process.env.API_VERSION || 'v1',
    description: 'Location-based AR game with AI-generated quests',
    endpoints: {
      auth: '/api/v1/auth',
      users: '/api/v1/users',
      quests: '/api/v1/quests',
      arObjects: '/api/v1/ar-objects',
      transactions: '/api/v1/transactions',
      achievements: '/api/v1/achievements',
      leaderboards: '/api/v1/leaderboards',
      social: '/api/v1/social',
      multiplayer: '/api/v1/multiplayer',
      analytics: '/api/v1/analytics',
      brandPartnerships: '/api/v1/brand-partnerships',
      admin: '/api/v1/admin',
      personality: '/api/v1/personality',
    },
  });
});

// API Routes
const apiVersion = process.env.API_VERSION || 'v1';
app.use(`/api/${apiVersion}/auth`, authRoutes);
app.use(`/api/${apiVersion}/users`, userRoutes);
app.use(`/api/${apiVersion}/quests`, questRoutes);
app.use(`/api/${apiVersion}/ar-objects`, arObjectRoutes);
app.use(`/api/${apiVersion}/transactions`, transactionRoutes);
app.use(`/api/${apiVersion}/achievements`, achievementRoutes);
app.use(`/api/${apiVersion}/leaderboards`, leaderboardRoutes);
app.use(`/api/${apiVersion}/social`, socialRoutes);
app.use(`/api/${apiVersion}/multiplayer`, multiplayerRoutes);
app.use(`/api/${apiVersion}/analytics`, analyticsRoutes);
app.use(`/api/${apiVersion}/brand-partnerships`, brandPartnershipRoutes);
app.use(`/api/${apiVersion}/admin`, adminRoutes);
app.use(`/api/${apiVersion}/personality`, personalityRoutes);

// Serve static files (AR models, images, etc.)
app.use('/static', express.static('public'));

// 404 handler
app.use((req: Request, res: Response) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.url} not found`,
    timestamp: new Date().toISOString(),
  });
});

// Error handling middleware
app.use(errorHandler);

// Initialize WebSocket
initializeWebSocket(io);

// Database connections
const initializeDatabases = async (): Promise<void> => {
  try {
    // Test PostgreSQL connection
    const client = await pgPool.connect();
    logger.info('PostgreSQL connection established');
    client.release();

    // Connect to MongoDB
    await connectMongoDB();

    // Connect to Redis
    await connectRedis();

    logger.info('All databases connected successfully');
  } catch (error) {
    logger.error('Database initialization error:', error);
    process.exit(1);
  }
};

// Graceful shutdown
const gracefulShutdown = async (signal: string): Promise<void> => {
  logger.info(`${signal} received, starting graceful shutdown`);

  // Close HTTP server
  httpServer.close(async () => {
    logger.info('HTTP server closed');

    try {
      // Close database connections
      await closeConnections();
      logger.info('Database connections closed');
      process.exit(0);
    } catch (error) {
      logger.error('Error during shutdown:', error);
      process.exit(1);
    }
  });

  // Force shutdown after 30 seconds
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 30000);
};

// Handle shutdown signals
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle uncaught exceptions
process.on('uncaughtException', (error: Error) => {
  logger.error('Uncaught Exception:', error);
  gracefulShutdown('UNCAUGHT_EXCEPTION');
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  gracefulShutdown('UNHANDLED_REJECTION');
});

// Start server
const PORT = process.env.PORT || 3000;

const startServer = async (): Promise<void> => {
  try {
    await initializeDatabases();

    httpServer.listen(PORT, () => {
      logger.info(`
╔═══════════════════════════════════════════════════════╗
║                                                       ║
║           LifeQuest AR Server Started                ║
║                                                       ║
║  Environment: ${process.env.NODE_ENV?.padEnd(38) || 'development'.padEnd(38)}  ║
║  Port:        ${String(PORT).padEnd(38)}  ║
║  API Version: ${(process.env.API_VERSION || 'v1').padEnd(38)}  ║
║                                                       ║
║  Health:      http://localhost:${PORT}/health${' '.repeat(20)} ║
║  API Docs:    http://localhost:${PORT}/api${' '.repeat(22)} ║
║                                                       ║
╚═══════════════════════════════════════════════════════╝
      `);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Start the server
startServer();

export { app, io };
