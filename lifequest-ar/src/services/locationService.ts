import { getDistance, isPointWithinRadius } from 'geolib';
import { pgPool } from '../config/database';
import QuestContent from '../models/mongodb/QuestContent';
import GameSession from '../models/mongodb/GameSession';
import { logger } from '../utils/logger';
import { ApplicationError } from '../middleware/errorHandler';

interface Location {
  latitude: number;
  longitude: number;
}

interface QuestReward {
  experience: number;
  coins: number;
  items: any[];
  newLevel?: number;
}

class LocationService {
  /**
   * Calculate distance between two points
   */
  calculateDistance(point1: Location, point2: Location): number {
    return getDistance(point1, point2); // Returns distance in meters
  }

  /**
   * Check if user is within quest radius
   */
  isWithinQuestRadius(userLocation: Location, questLocation: Location, radius: number): boolean {
    return isPointWithinRadius(
      userLocation,
      questLocation,
      radius
    );
  }

  /**
   * Get nearby quests based on location
   */
  async getNearbyQuests(
    latitude: number,
    longitude: number,
    radiusMeters: number = 1000
  ): Promise<any[]> {
    try {
      const result = await pgPool.query(
        `SELECT
          *,
          ST_Distance(
            location::geography,
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
          ) as distance
         FROM quests
         WHERE is_active = true
         AND ST_DWithin(
           location::geography,
           ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
           $3
         )
         ORDER BY distance ASC`,
        [longitude, latitude, radiusMeters]
      );

      return result.rows;
    } catch (error) {
      logger.error('Error getting nearby quests:', error);
      throw error;
    }
  }

  /**
   * Get quest content from MongoDB
   */
  async getQuestContent(questId: string): Promise<any> {
    try {
      const content = await QuestContent.findOne({ questId });
      return content;
    } catch (error) {
      logger.error(`Error getting quest content for ${questId}:`, error);
      return null;
    }
  }

  /**
   * Track user location in game session
   */
  async trackUserLocation(
    userId: string,
    sessionId: string,
    location: Location,
    accuracy: number
  ): Promise<void> {
    try {
      await GameSession.findOneAndUpdate(
        { sessionId },
        {
          $set: {
            currentLocation: {
              type: 'Point',
              coordinates: [location.longitude, location.latitude],
            },
          },
          $push: {
            locationHistory: {
              timestamp: new Date(),
              location: {
                type: 'Point',
                coordinates: [location.longitude, location.latitude],
              },
              accuracy,
            },
          },
        },
        { upsert: true }
      );
    } catch (error) {
      logger.error('Error tracking user location:', error);
    }
  }

  /**
   * Calculate total distance traveled in a session
   */
  async calculateSessionDistance(sessionId: string): Promise<number> {
    try {
      const session = await GameSession.findOne({ sessionId });

      if (!session || !session.locationHistory || session.locationHistory.length < 2) {
        return 0;
      }

      let totalDistance = 0;

      for (let i = 1; i < session.locationHistory.length; i++) {
        const prev = session.locationHistory[i - 1];
        const curr = session.locationHistory[i];

        const distance = this.calculateDistance(
          {
            latitude: prev.location.coordinates[1],
            longitude: prev.location.coordinates[0],
          },
          {
            latitude: curr.location.coordinates[1],
            longitude: curr.location.coordinates[0],
          }
        );

        totalDistance += distance;
      }

      return totalDistance;
    } catch (error) {
      logger.error('Error calculating session distance:', error);
      return 0;
    }
  }

  /**
   * Get popular locations based on user activity
   */
  async getPopularLocations(limit: number = 10): Promise<any[]> {
    try {
      const result = await pgPool.query(
        `SELECT
          ST_X(location::geometry) as longitude,
          ST_Y(location::geometry) as latitude,
          COUNT(*) as completion_count,
          AVG(rating) as avg_rating
         FROM quests q
         JOIN user_quest_progress uqp ON q.id = uqp.quest_id
         WHERE uqp.status = 'completed'
         GROUP BY location
         ORDER BY completion_count DESC, avg_rating DESC
         LIMIT $1`,
        [limit]
      );

      return result.rows;
    } catch (error) {
      logger.error('Error getting popular locations:', error);
      return [];
    }
  }

  /**
   * Check for nearby multiplayer sessions
   */
  async getNearbyMultiplayerSessions(
    latitude: number,
    longitude: number,
    radiusMeters: number = 500
  ): Promise<any[]> {
    try {
      const result = await pgPool.query(
        `SELECT
          *,
          ST_Distance(
            location::geography,
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
          ) as distance
         FROM multiplayer_sessions
         WHERE status = 'waiting'
         AND current_players < max_players
         AND ST_DWithin(
           location::geography,
           ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
           $3
         )
         ORDER BY distance ASC`,
        [longitude, latitude, radiusMeters]
      );

      return result.rows;
    } catch (error) {
      logger.error('Error getting nearby multiplayer sessions:', error);
      return [];
    }
  }

  /**
   * Validate quest location completion
   */
  async validateQuestLocationCheck(
    questId: string,
    userLocation: Location
  ): Promise<{ valid: boolean; distance?: number }> {
    try {
      const questResult = await pgPool.query(
        `SELECT
          ST_X(location::geometry) as longitude,
          ST_Y(location::geometry) as latitude,
          radius_meters
         FROM quests
         WHERE id = $1`,
        [questId]
      );

      if (questResult.rows.length === 0) {
        return { valid: false };
      }

      const quest = questResult.rows[0];
      const questLocation: Location = {
        latitude: quest.latitude,
        longitude: quest.longitude,
      };

      const distance = this.calculateDistance(userLocation, questLocation);
      const valid = distance <= quest.radius_meters;

      return { valid, distance };
    } catch (error) {
      logger.error('Error validating quest location:', error);
      return { valid: false };
    }
  }

  /**
   * Award rewards for completing quest
   */
  async awardQuestRewards(userId: string, quest: any): Promise<QuestReward> {
    const client = await pgPool.connect();

    try {
      await client.query('BEGIN');

      // Calculate rewards
      const experienceReward = quest.experience_reward || 100;
      const coinReward = quest.coin_reward || 50;

      // Get current user stats
      const userResult = await client.query(
        'SELECT experience_points, level FROM users WHERE id = $1',
        [userId]
      );

      const currentXP = userResult.rows[0].experience_points;
      const currentLevel = userResult.rows[0].level;

      const newXP = currentXP + experienceReward;

      // Calculate new level (simple formula: level = floor(sqrt(XP / 100)))
      const newLevel = Math.floor(Math.sqrt(newXP / 100)) + 1;
      const leveledUp = newLevel > currentLevel;

      // Update user stats
      await client.query(
        `UPDATE users
         SET experience_points = $1,
             level = $2,
             total_quests_completed = total_quests_completed + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3`,
        [newXP, newLevel, userId]
      );

      // Award item rewards if any
      const items: any[] = [];
      if (quest.item_rewards) {
        const itemRewards = typeof quest.item_rewards === 'string'
          ? JSON.parse(quest.item_rewards)
          : quest.item_rewards;

        for (const itemReward of itemRewards) {
          await client.query(
            `INSERT INTO user_inventory (user_id, ar_object_id, acquisition_method, quantity)
             VALUES ($1, $2, 'quest_reward', $3)
             ON CONFLICT (user_id, ar_object_id)
             DO UPDATE SET quantity = user_inventory.quantity + $3`,
            [userId, itemReward.itemId, itemReward.quantity || 1]
          );

          items.push(itemReward);
        }
      }

      await client.query('COMMIT');

      logger.info(`Rewards awarded to user ${userId} for quest ${quest.id}`);

      return {
        experience: experienceReward,
        coins: coinReward,
        items,
        newLevel: leveledUp ? newLevel : undefined,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error awarding quest rewards:', error);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get location-based statistics for a user
   */
  async getUserLocationStats(userId: string): Promise<any> {
    try {
      const result = await pgPool.query(
        `SELECT
          COUNT(DISTINCT ST_SnapToGrid(location::geometry, 0.001)) as unique_locations_visited,
          AVG(ST_Distance(
            location::geography,
            LAG(location::geography) OVER (ORDER BY uqp.completed_at)
          )) as avg_distance_between_quests
         FROM user_quest_progress uqp
         JOIN quests q ON q.id = uqp.quest_id
         WHERE uqp.user_id = $1
         AND uqp.status = 'completed'`,
        [userId]
      );

      return result.rows[0];
    } catch (error) {
      logger.error('Error getting user location stats:', error);
      return {};
    }
  }

  /**
   * Suggest optimal quest route
   */
  async suggestQuestRoute(
    userLocation: Location,
    questIds: string[]
  ): Promise<{ route: string[]; totalDistance: number }> {
    try {
      // Get quest locations
      const questsResult = await pgPool.query(
        `SELECT
          id,
          ST_X(location::geometry) as longitude,
          ST_Y(location::geometry) as latitude
         FROM quests
         WHERE id = ANY($1)`,
        [questIds]
      );

      if (questsResult.rows.length === 0) {
        return { route: [], totalDistance: 0 };
      }

      // Simple nearest neighbor algorithm for route optimization
      const quests = questsResult.rows.map((q) => ({
        id: q.id,
        location: { latitude: q.latitude, longitude: q.longitude },
      }));

      const route: string[] = [];
      let currentLocation = userLocation;
      let remainingQuests = [...quests];
      let totalDistance = 0;

      while (remainingQuests.length > 0) {
        // Find nearest quest
        let nearestIndex = 0;
        let nearestDistance = this.calculateDistance(currentLocation, remainingQuests[0].location);

        for (let i = 1; i < remainingQuests.length; i++) {
          const distance = this.calculateDistance(currentLocation, remainingQuests[i].location);
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearestIndex = i;
          }
        }

        // Add to route
        route.push(remainingQuests[nearestIndex].id);
        totalDistance += nearestDistance;
        currentLocation = remainingQuests[nearestIndex].location;

        // Remove from remaining
        remainingQuests.splice(nearestIndex, 1);
      }

      return { route, totalDistance };
    } catch (error) {
      logger.error('Error suggesting quest route:', error);
      return { route: questIds, totalDistance: 0 };
    }
  }
}

export default new LocationService();
