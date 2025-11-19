/**
 * API Client - Handles all API communications
 */

class APIClient {
  constructor() {
    this.baseURL = window.location.origin + '/api/v1';
    this.token = localStorage.getItem('authToken');
    this.refreshToken = localStorage.getItem('refreshToken');
  }

  /**
   * Set authentication token
   */
  setToken(token, refreshToken = null) {
    this.token = token;
    localStorage.setItem('authToken', token);

    if (refreshToken) {
      this.refreshToken = refreshToken;
      localStorage.setItem('refreshToken', refreshToken);
    }
  }

  /**
   * Clear authentication
   */
  clearAuth() {
    this.token = null;
    this.refreshToken = null;
    localStorage.removeItem('authToken');
    localStorage.removeItem('refreshToken');
  }

  /**
   * Make API request
   */
  async request(endpoint, options = {}) {
    const url = `${this.baseURL}${endpoint}`;
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      // Handle 401 - try to refresh token
      if (response.status === 401 && this.refreshToken) {
        const refreshed = await this.refreshAccessToken();
        if (refreshed) {
          // Retry original request
          headers['Authorization'] = `Bearer ${this.token}`;
          const retryResponse = await fetch(url, { ...options, headers });
          return this.handleResponse(retryResponse);
        } else {
          this.clearAuth();
          window.location.href = '/login';
          throw new Error('Authentication failed');
        }
      }

      return this.handleResponse(response);
    } catch (error) {
      console.error('API Request error:', error);
      throw error;
    }
  }

  /**
   * Handle API response
   */
  async handleResponse(response) {
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'API request failed');
    }

    return data;
  }

  /**
   * Refresh access token
   */
  async refreshAccessToken() {
    try {
      const response = await fetch(`${this.baseURL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: this.refreshToken }),
      });

      if (response.ok) {
        const data = await response.json();
        this.setToken(data.data.token);
        return true;
      }

      return false;
    } catch (error) {
      console.error('Token refresh error:', error);
      return false;
    }
  }

  // Authentication APIs

  async register(email, username, password, displayName) {
    const response = await this.request('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, username, password, displayName }),
    });

    if (response.data.token) {
      this.setToken(response.data.token, response.data.refreshToken);
    }

    return response;
  }

  async login(emailOrUsername, password) {
    const response = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ emailOrUsername, password }),
    });

    if (response.data.token) {
      this.setToken(response.data.token, response.data.refreshToken);
    }

    return response;
  }

  async logout() {
    await this.request('/auth/logout', { method: 'POST' });
    this.clearAuth();
  }

  async getCurrentUser() {
    return this.request('/auth/me');
  }

  async changePassword(currentPassword, newPassword) {
    return this.request('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  // Quest APIs

  async getNearbyQuests(latitude, longitude, radius = 1000, filters = {}) {
    const params = new URLSearchParams({
      latitude,
      longitude,
      radius,
      ...filters,
    });

    return this.request(`/quests/nearby?${params}`);
  }

  async generateQuest(location, options = {}) {
    return this.request('/quests/generate', {
      method: 'POST',
      body: JSON.stringify({ ...location, ...options }),
    });
  }

  async getQuest(questId) {
    return this.request(`/quests/${questId}`);
  }

  async startQuest(questId) {
    return this.request(`/quests/${questId}/start`, { method: 'POST' });
  }

  async updateQuestProgress(questId, progressData, status) {
    return this.request(`/quests/${questId}/progress`, {
      method: 'PUT',
      body: JSON.stringify({ progressData, status }),
    });
  }

  async completeQuest(questId, rating, feedback, completionData) {
    return this.request(`/quests/${questId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ rating, feedback, completionData }),
    });
  }

  async getActiveQuests() {
    return this.request('/quests/user/active');
  }

  async getCompletedQuests(page = 1, limit = 20) {
    return this.request(`/quests/user/completed?page=${page}&limit=${limit}`);
  }

  // User APIs

  async updateProfile(profileData) {
    return this.request('/users/profile', {
      method: 'PUT',
      body: JSON.stringify(profileData),
    });
  }

  async uploadAvatar(file) {
    const formData = new FormData();
    formData.append('avatar', file);

    return this.request('/users/avatar', {
      method: 'POST',
      headers: {},
      body: formData,
    });
  }

  async getUserStats() {
    return this.request('/users/stats');
  }

  // AR Object APIs

  async getARObjects(filters = {}) {
    const params = new URLSearchParams(filters);
    return this.request(`/ar-objects?${params}`);
  }

  async getARObject(objectId) {
    return this.request(`/ar-objects/${objectId}`);
  }

  async getUserInventory() {
    return this.request('/ar-objects/inventory');
  }

  async equipARObject(objectId) {
    return this.request(`/ar-objects/${objectId}/equip`, { method: 'POST' });
  }

  async purchaseARObject(objectId, paymentMethod) {
    return this.request(`/ar-objects/${objectId}/purchase`, {
      method: 'POST',
      body: JSON.stringify({ paymentMethod }),
    });
  }

  // Achievement APIs

  async getAchievements() {
    return this.request('/achievements');
  }

  async getUserAchievements() {
    return this.request('/achievements/user');
  }

  async checkAchievementProgress(achievementId) {
    return this.request(`/achievements/${achievementId}/progress`);
  }

  // Leaderboard APIs

  async getLeaderboard(type = 'global_xp', period = 'all_time', limit = 100) {
    return this.request(`/leaderboards/${type}?period=${period}&limit=${limit}`);
  }

  async getUserRank(type = 'global_xp') {
    return this.request(`/leaderboards/${type}/rank`);
  }

  // Social APIs

  async searchUsers(query) {
    return this.request(`/social/search?q=${encodeURIComponent(query)}`);
  }

  async sendFriendRequest(userId) {
    return this.request(`/social/friends/request/${userId}`, { method: 'POST' });
  }

  async acceptFriendRequest(userId) {
    return this.request(`/social/friends/accept/${userId}`, { method: 'POST' });
  }

  async getFriends() {
    return this.request('/social/friends');
  }

  async removeFriend(userId) {
    return this.request(`/social/friends/${userId}`, { method: 'DELETE' });
  }

  async getFriendActivity() {
    return this.request('/social/friends/activity');
  }

  // Multiplayer APIs

  async getNearbyMultiplayerSessions(latitude, longitude, radius = 500) {
    return this.request(`/multiplayer/sessions/nearby?latitude=${latitude}&longitude=${longitude}&radius=${radius}`);
  }

  async createMultiplayerSession(sessionData) {
    return this.request('/multiplayer/sessions', {
      method: 'POST',
      body: JSON.stringify(sessionData),
    });
  }

  async joinMultiplayerSession(sessionId) {
    return this.request(`/multiplayer/sessions/${sessionId}/join`, { method: 'POST' });
  }

  async leaveMultiplayerSession(sessionId) {
    return this.request(`/multiplayer/sessions/${sessionId}/leave`, { method: 'POST' });
  }

  // Analytics APIs

  async trackEvent(eventType, eventName, properties) {
    return this.request('/analytics/events', {
      method: 'POST',
      body: JSON.stringify({
        eventType,
        eventName,
        properties,
        timestamp: new Date().toISOString(),
      }),
    });
  }

  async submitGameSession(sessionData) {
    return this.request('/analytics/sessions', {
      method: 'POST',
      body: JSON.stringify(sessionData),
    });
  }

  // Personality APIs

  async getPersonalityAssessment() {
    return this.request('/personality/assessment');
  }

  async submitPersonalityAssessment(answers) {
    return this.request('/personality/assessment', {
      method: 'POST',
      body: JSON.stringify({ answers }),
    });
  }

  async getUserPreferences() {
    return this.request('/personality/preferences');
  }

  async updateUserPreferences(preferences) {
    return this.request('/personality/preferences', {
      method: 'PUT',
      body: JSON.stringify(preferences),
    });
  }

  // Transaction APIs

  async getTransactionHistory(page = 1, limit = 20) {
    return this.request(`/transactions?page=${page}&limit=${limit}`);
  }

  async createPaymentIntent(amount, currency = 'USD', itemType, itemId) {
    return this.request('/transactions/payment-intent', {
      method: 'POST',
      body: JSON.stringify({ amount, currency, itemType, itemId }),
    });
  }

  async subscribeToPremium(plan) {
    return this.request('/transactions/subscribe', {
      method: 'POST',
      body: JSON.stringify({ plan }),
    });
  }

  async cancelSubscription() {
    return this.request('/transactions/subscription', { method: 'DELETE' });
  }

  // Notification APIs

  async getNotifications(page = 1, limit = 20) {
    return this.request(`/notifications?page=${page}&limit=${limit}`);
  }

  async markNotificationAsRead(notificationId) {
    return this.request(`/notifications/${notificationId}/read`, { method: 'POST' });
  }

  async markAllNotificationsAsRead() {
    return this.request('/notifications/read-all', { method: 'POST' });
  }
}

export default new APIClient();
