/**
 * Quest Manager - Handles quest logic and state
 */

import apiClient from './api-client.js';

class QuestManager {
  constructor() {
    this.activeQuests = [];
    this.nearbyQuests = [];
    this.currentQuest = null;
    this.questCheckInterval = null;
    this.updateCallbacks = [];
  }

  /**
   * Initialize quest manager
   */
  async initialize() {
    console.log('Initializing Quest Manager...');

    // Load active quests
    await this.loadActiveQuests();

    // Start periodic quest checks
    this.startQuestChecks();

    // Listen for location updates
    window.addEventListener('locationupdate', (event) => {
      this.onLocationUpdate(event.detail);
    });
  }

  /**
   * Load active quests from API
   */
  async loadActiveQuests() {
    try {
      const response = await apiClient.getActiveQuests();
      this.activeQuests = response.data.quests || [];
      this.notifyUpdate('activeQuestsLoaded', this.activeQuests);
      console.log('Active quests loaded:', this.activeQuests.length);
    } catch (error) {
      console.error('Error loading active quests:', error);
    }
  }

  /**
   * Load nearby quests
   */
  async loadNearbyQuests(latitude, longitude, radius = 1000) {
    try {
      const response = await apiClient.getNearbyQuests(latitude, longitude, radius);
      this.nearbyQuests = response.data.quests || [];
      this.notifyUpdate('nearbyQuestsLoaded', this.nearbyQuests);
      console.log('Nearby quests loaded:', this.nearbyQuests.length);
      return this.nearbyQuests;
    } catch (error) {
      console.error('Error loading nearby quests:', error);
      return [];
    }
  }

  /**
   * Generate AI quest at current location
   */
  async generateQuest(location, options = {}) {
    try {
      const response = await apiClient.generateQuest(location, options);
      const quest = response.data.quest;

      console.log('Quest generated:', quest);
      this.notifyUpdate('questGenerated', quest);

      return quest;
    } catch (error) {
      console.error('Error generating quest:', error);
      throw error;
    }
  }

  /**
   * Start a quest
   */
  async startQuest(questId) {
    try {
      const response = await apiClient.startQuest(questId);
      const quest = response.data.quest;

      this.currentQuest = quest;
      this.activeQuests.push(quest);

      this.notifyUpdate('questStarted', quest);
      console.log('Quest started:', quest.title);

      // Track analytics
      await apiClient.trackEvent('quest', 'quest_started', {
        questId: quest.id,
        questType: quest.quest_type,
        difficulty: quest.difficulty,
      });

      return quest;
    } catch (error) {
      console.error('Error starting quest:', error);
      throw error;
    }
  }

  /**
   * Update quest progress
   */
  async updateProgress(questId, progressData, status = null) {
    try {
      const response = await apiClient.updateQuestProgress(questId, progressData, status);
      const progress = response.data.progress;

      // Update local quest data
      const quest = this.activeQuests.find((q) => q.id === questId);
      if (quest) {
        quest.progress_data = progressData;
        if (status) {
          quest.status = status;
        }
      }

      this.notifyUpdate('questProgressUpdated', { questId, progress });
      console.log('Quest progress updated:', questId);

      return progress;
    } catch (error) {
      console.error('Error updating quest progress:', error);
      throw error;
    }
  }

  /**
   * Complete a quest
   */
  async completeQuest(questId, rating = null, feedback = null, completionData = {}) {
    try {
      const response = await apiClient.completeQuest(questId, rating, feedback, completionData);
      const rewards = response.data.rewards;

      // Remove from active quests
      this.activeQuests = this.activeQuests.filter((q) => q.id !== questId);

      if (this.currentQuest && this.currentQuest.id === questId) {
        this.currentQuest = null;
      }

      this.notifyUpdate('questCompleted', { questId, rewards });
      console.log('Quest completed:', questId, 'Rewards:', rewards);

      // Track analytics
      await apiClient.trackEvent('quest', 'quest_completed', {
        questId,
        completionTime: response.data.completionTime,
        rating,
      });

      return rewards;
    } catch (error) {
      console.error('Error completing quest:', error);
      throw error;
    }
  }

  /**
   * Get quest details
   */
  async getQuestDetails(questId) {
    try {
      const response = await apiClient.getQuest(questId);
      return response.data.quest;
    } catch (error) {
      console.error('Error getting quest details:', error);
      throw error;
    }
  }

  /**
   * Set current quest
   */
  setCurrentQuest(quest) {
    this.currentQuest = quest;
    this.notifyUpdate('currentQuestChanged', quest);
  }

  /**
   * Get current quest
   */
  getCurrentQuest() {
    return this.currentQuest;
  }

  /**
   * Get active quests
   */
  getActiveQuests() {
    return this.activeQuests;
  }

  /**
   * Get nearby quests
   */
  getNearbyQuests() {
    return this.nearbyQuests;
  }

  /**
   * Check quest completion criteria
   */
  checkQuestCriteria(quest, userLocation) {
    if (!quest || !quest.success_criteria) {
      return false;
    }

    const criteria = typeof quest.success_criteria === 'string'
      ? JSON.parse(quest.success_criteria)
      : quest.success_criteria;

    const progress = quest.progress_data || { currentStep: 0 };

    // Check location-based criteria
    if (criteria.requiresLocation) {
      const distance = this.calculateDistance(
        userLocation,
        { latitude: quest.latitude, longitude: quest.longitude }
      );

      if (distance > quest.radius_meters) {
        return false;
      }
    }

    // Check step-based criteria
    if (criteria.steps) {
      return progress.currentStep >= criteria.steps;
    }

    return true;
  }

  /**
   * Calculate distance between two points (Haversine formula)
   */
  calculateDistance(point1, point2) {
    const R = 6371e3; // Earth's radius in meters
    const φ1 = (point1.latitude * Math.PI) / 180;
    const φ2 = (point2.latitude * Math.PI) / 180;
    const Δφ = ((point2.latitude - point1.latitude) * Math.PI) / 180;
    const Δλ = ((point2.longitude - point1.longitude) * Math.PI) / 180;

    const a =
      Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
      Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
  }

  /**
   * Handle location updates
   */
  async onLocationUpdate(location) {
    // Check active quests for proximity
    for (const quest of this.activeQuests) {
      const distance = this.calculateDistance(location, {
        latitude: quest.latitude,
        longitude: quest.longitude,
      });

      if (distance <= quest.radius_meters) {
        this.notifyUpdate('questLocationReached', { quest, distance });
      }
    }

    // Update nearby quests periodically
    const now = Date.now();
    if (!this.lastNearbyQuestUpdate || now - this.lastNearbyQuestUpdate > 60000) {
      await this.loadNearbyQuests(location.latitude, location.longitude);
      this.lastNearbyQuestUpdate = now;
    }
  }

  /**
   * Start periodic quest checks
   */
  startQuestChecks() {
    if (this.questCheckInterval) {
      clearInterval(this.questCheckInterval);
    }

    this.questCheckInterval = setInterval(() => {
      this.performQuestChecks();
    }, 10000); // Check every 10 seconds
  }

  /**
   * Perform periodic quest checks
   */
  async performQuestChecks() {
    // Check for quest expirations
    const now = Date.now();

    for (const quest of this.activeQuests) {
      if (quest.time_limit_minutes) {
        const startTime = new Date(quest.started_at).getTime();
        const elapsedMinutes = (now - startTime) / 60000;

        if (elapsedMinutes >= quest.time_limit_minutes) {
          this.notifyUpdate('questExpired', quest);
        }
      }
    }
  }

  /**
   * Stop quest checks
   */
  stopQuestChecks() {
    if (this.questCheckInterval) {
      clearInterval(this.questCheckInterval);
      this.questCheckInterval = null;
    }
  }

  /**
   * Subscribe to quest updates
   */
  onUpdate(callback) {
    this.updateCallbacks.push(callback);
  }

  /**
   * Notify subscribers of updates
   */
  notifyUpdate(type, data) {
    this.updateCallbacks.forEach((callback) => {
      try {
        callback(type, data);
      } catch (error) {
        console.error('Error in quest update callback:', error);
      }
    });
  }

  /**
   * Cleanup
   */
  dispose() {
    this.stopQuestChecks();
    this.updateCallbacks = [];
  }
}

export default new QuestManager();
