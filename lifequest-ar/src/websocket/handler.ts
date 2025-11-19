import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { pgPool } from '../config/database';
import GameSession from '../models/mongodb/GameSession';
import { logger } from '../utils/logger';

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
}

export const initializeWebSocket = (io: SocketIOServer): void => {
  logger.info('Initializing WebSocket server...');

  // Authentication middleware
  io.use(async (socket: AuthenticatedSocket, next) => {
    try {
      const token = socket.handshake.auth.token;

      if (!token) {
        return next(new Error('Authentication error'));
      }

      const jwtSecret = process.env.JWT_SECRET;
      if (!jwtSecret) {
        return next(new Error('Server configuration error'));
      }

      const decoded = jwt.verify(token, jwtSecret) as any;

      // Verify user exists
      const result = await pgPool.query(
        'SELECT id, username FROM users WHERE id = $1 AND is_active = true',
        [decoded.id]
      );

      if (result.rows.length === 0) {
        return next(new Error('User not found'));
      }

      socket.userId = decoded.id;
      socket.username = result.rows[0].username;

      next();
    } catch (error) {
      logger.error('WebSocket authentication error:', error);
      next(new Error('Authentication error'));
    }
  });

  // Connection handler
  io.on('connection', (socket: AuthenticatedSocket) => {
    logger.info(`User connected: ${socket.userId} (${socket.username})`);

    // Join user's personal room
    socket.join(`user:${socket.userId}`);

    // Handle location updates
    socket.on('location:update', async (data: any) => {
      try {
        await handleLocationUpdate(socket, data);
      } catch (error) {
        logger.error('Error handling location update:', error);
      }
    });

    // Handle quest events
    socket.on('quest:start', async (data: any) => {
      try {
        await handleQuestStart(socket, data);
      } catch (error) {
        logger.error('Error handling quest start:', error);
      }
    });

    socket.on('quest:progress', async (data: any) => {
      try {
        await handleQuestProgress(socket, data);
      } catch (error) {
        logger.error('Error handling quest progress:', error);
      }
    });

    socket.on('quest:complete', async (data: any) => {
      try {
        await handleQuestComplete(socket, data);
      } catch (error) {
        logger.error('Error handling quest complete:', error);
      }
    });

    // Handle multiplayer events
    socket.on('multiplayer:create', async (data: any) => {
      try {
        await handleMultiplayerCreate(socket, io, data);
      } catch (error) {
        logger.error('Error handling multiplayer create:', error);
      }
    });

    socket.on('multiplayer:join', async (data: any) => {
      try {
        await handleMultiplayerJoin(socket, io, data);
      } catch (error) {
        logger.error('Error handling multiplayer join:', error);
      }
    });

    socket.on('multiplayer:leave', async (data: any) => {
      try {
        await handleMultiplayerLeave(socket, io, data);
      } catch (error) {
        logger.error('Error handling multiplayer leave:', error);
      }
    });

    socket.on('multiplayer:message', async (data: any) => {
      try {
        await handleMultiplayerMessage(socket, io, data);
      } catch (error) {
        logger.error('Error handling multiplayer message:', error);
      }
    });

    // Handle AR interactions
    socket.on('ar:interact', async (data: any) => {
      try {
        await handleARInteraction(socket, data);
      } catch (error) {
        logger.error('Error handling AR interaction:', error);
      }
    });

    // Handle social events
    socket.on('social:friend_request', async (data: any) => {
      try {
        await handleFriendRequest(socket, io, data);
      } catch (error) {
        logger.error('Error handling friend request:', error);
      }
    });

    socket.on('social:friend_accept', async (data: any) => {
      try {
        await handleFriendAccept(socket, io, data);
      } catch (error) {
        logger.error('Error handling friend accept:', error);
      }
    });

    // Handle chat
    socket.on('chat:send', async (data: any) => {
      try {
        await handleChatMessage(socket, io, data);
      } catch (error) {
        logger.error('Error handling chat message:', error);
      }
    });

    // Disconnect handler
    socket.on('disconnect', () => {
      logger.info(`User disconnected: ${socket.userId}`);
      handleDisconnect(socket, io);
    });
  });

  logger.info('WebSocket server initialized');
};

// Event handlers

async function handleLocationUpdate(socket: AuthenticatedSocket, data: any): Promise<void> {
  const { latitude, longitude, accuracy, sessionId } = data;

  // Update game session
  await GameSession.findOneAndUpdate(
    { sessionId },
    {
      $set: {
        currentLocation: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
      },
      $push: {
        locationHistory: {
          timestamp: new Date(),
          location: {
            type: 'Point',
            coordinates: [longitude, latitude],
          },
          accuracy,
        },
      },
    },
    { upsert: true }
  );

  // Update user's last location
  await pgPool.query(
    `UPDATE users
     SET last_location = ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
     WHERE id = $3`,
    [longitude, latitude, socket.userId]
  );

  // Check for nearby friends
  const nearbyFriendsResult = await pgPool.query(
    `SELECT
      u.id, u.username, u.display_name,
      ST_Distance(
        u.last_location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
      ) as distance
     FROM users u
     JOIN social_connections sc ON (sc.friend_id = u.id AND sc.user_id = $3)
     WHERE sc.status = 'accepted'
     AND u.last_location IS NOT NULL
     AND ST_DWithin(
       u.last_location,
       ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
       500
     )`,
    [longitude, latitude, socket.userId]
  );

  if (nearbyFriendsResult.rows.length > 0) {
    socket.emit('friends:nearby', { friends: nearbyFriendsResult.rows });
  }
}

async function handleQuestStart(socket: AuthenticatedSocket, data: any): Promise<void> {
  const { questId } = data;

  // Notify friends
  const friendsResult = await pgPool.query(
    `SELECT friend_id FROM social_connections
     WHERE user_id = $1 AND status = 'accepted'`,
    [socket.userId]
  );

  friendsResult.rows.forEach((row) => {
    socket.to(`user:${row.friend_id}`).emit('friend:quest_started', {
      userId: socket.userId,
      username: socket.username,
      questId,
    });
  });
}

async function handleQuestProgress(socket: AuthenticatedSocket, data: any): Promise<void> {
  const { questId, progress } = data;

  // Emit progress update back to user
  socket.emit('quest:progress_updated', {
    questId,
    progress,
  });
}

async function handleQuestComplete(socket: AuthenticatedSocket, data: any): Promise<void> {
  const { questId, rewards } = data;

  // Emit completion event
  socket.emit('quest:completed', {
    questId,
    rewards,
  });

  // Notify friends
  const friendsResult = await pgPool.query(
    `SELECT friend_id FROM social_connections
     WHERE user_id = $1 AND status = 'accepted'`,
    [socket.userId]
  );

  friendsResult.rows.forEach((row) => {
    socket.to(`user:${row.friend_id}`).emit('friend:quest_completed', {
      userId: socket.userId,
      username: socket.username,
      questId,
    });
  });
}

async function handleMultiplayerCreate(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { sessionName, questId, maxPlayers, location } = data;

  const sessionId = `mp:${Date.now()}`;
  socket.join(sessionId);

  // Create multiplayer session in database
  await pgPool.query(
    `INSERT INTO multiplayer_sessions (
      id, session_name, quest_id, max_players, current_players,
      status, location, created_by
    ) VALUES ($1, $2, $3, $4, 1, 'waiting', ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography, $7)`,
    [
      sessionId,
      sessionName,
      questId,
      maxPlayers,
      location.longitude,
      location.latitude,
      socket.userId,
    ]
  );

  // Add creator as participant
  await pgPool.query(
    `INSERT INTO multiplayer_participants (session_id, user_id, role)
     VALUES ($1, $2, 'host')`,
    [sessionId, socket.userId]
  );

  socket.emit('multiplayer:session_created', { sessionId });
}

async function handleMultiplayerJoin(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { sessionId } = data;

  // Check if session exists and has space
  const sessionResult = await pgPool.query(
    'SELECT * FROM multiplayer_sessions WHERE id = $1 AND status = $2',
    [sessionId, 'waiting']
  );

  if (sessionResult.rows.length === 0) {
    socket.emit('error', { message: 'Session not found or full' });
    return;
  }

  const session = sessionResult.rows[0];

  if (session.current_players >= session.max_players) {
    socket.emit('error', { message: 'Session is full' });
    return;
  }

  socket.join(sessionId);

  // Add participant
  await pgPool.query(
    `INSERT INTO multiplayer_participants (session_id, user_id, role)
     VALUES ($1, $2, 'participant')`,
    [sessionId, socket.userId]
  );

  // Update player count
  await pgPool.query(
    `UPDATE multiplayer_sessions
     SET current_players = current_players + 1
     WHERE id = $1`,
    [sessionId]
  );

  // Notify all players
  io.to(sessionId).emit('multiplayer:player_joined', {
    userId: socket.userId,
    username: socket.username,
  });
}

async function handleMultiplayerLeave(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { sessionId } = data;

  socket.leave(sessionId);

  // Remove participant
  await pgPool.query(
    `DELETE FROM multiplayer_participants
     WHERE session_id = $1 AND user_id = $2`,
    [sessionId, socket.userId]
  );

  // Update player count
  await pgPool.query(
    `UPDATE multiplayer_sessions
     SET current_players = current_players - 1
     WHERE id = $1`,
    [sessionId]
  );

  // Notify remaining players
  io.to(sessionId).emit('multiplayer:player_left', {
    userId: socket.userId,
    username: socket.username,
  });
}

async function handleMultiplayerMessage(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { sessionId, message } = data;

  // Broadcast message to session
  io.to(sessionId).emit('multiplayer:message', {
    userId: socket.userId,
    username: socket.username,
    message,
    timestamp: new Date(),
  });
}

async function handleARInteraction(socket: AuthenticatedSocket, data: any): Promise<void> {
  const { objectId, interactionType, location, sessionId } = data;

  // Track interaction in game session
  await GameSession.findOneAndUpdate(
    { sessionId },
    {
      $push: {
        arInteractions: {
          objectId,
          interactionType,
          timestamp: new Date(),
          location: {
            type: 'Point',
            coordinates: [location.longitude, location.latitude],
          },
        },
      },
    }
  );

  socket.emit('ar:interaction_recorded', { objectId, interactionType });
}

async function handleFriendRequest(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { friendId } = data;

  // Notify the friend
  io.to(`user:${friendId}`).emit('social:friend_request_received', {
    userId: socket.userId,
    username: socket.username,
  });
}

async function handleFriendAccept(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { friendId } = data;

  // Notify the requester
  io.to(`user:${friendId}`).emit('social:friend_request_accepted', {
    userId: socket.userId,
    username: socket.username,
  });
}

async function handleChatMessage(
  socket: AuthenticatedSocket,
  io: SocketIOServer,
  data: any
): Promise<void> {
  const { recipientId, message } = data;

  // Send message to recipient
  io.to(`user:${recipientId}`).emit('chat:message', {
    senderId: socket.userId,
    senderUsername: socket.username,
    message,
    timestamp: new Date(),
  });
}

async function handleDisconnect(socket: AuthenticatedSocket, io: SocketIOServer): Promise<void> {
  // Clean up any active multiplayer sessions
  const participantResult = await pgPool.query(
    'SELECT session_id FROM multiplayer_participants WHERE user_id = $1',
    [socket.userId]
  );

  for (const row of participantResult.rows) {
    const sessionId = row.session_id;

    // Notify session players
    io.to(sessionId).emit('multiplayer:player_disconnected', {
      userId: socket.userId,
      username: socket.username,
    });

    // Update player count
    await pgPool.query(
      `UPDATE multiplayer_sessions
       SET current_players = current_players - 1
       WHERE id = $1`,
      [sessionId]
    );
  }
}
