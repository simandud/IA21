/**
 * Main Application Entry Point
 */

import AREngine from './ar-engine.js';
import QuestManager from './quest-manager.js';
import apiClient from './api-client.js';

class LifeQuestApp {
  constructor() {
    this.arEngine = new AREngine();
    this.questManager = QuestManager;
    this.sessionId = `session-${Date.now()}`;
    this.isInitialized = false;
  }

  /**
   * Initialize the application
   */
  async initialize() {
    try {
      console.log('Initializing LifeQuest AR...');
      this.updateLoadingProgress(10, 'Checking authentication...');

      // Check if user is authenticated
      if (!apiClient.token) {
        window.location.href = '/login.html';
        return;
      }

      // Verify token and get user data
      this.updateLoadingProgress(20, 'Loading user profile...');
      const userData = await apiClient.getCurrentUser();
      this.currentUser = userData.data.user;

      // Initialize AR engine
      this.updateLoadingProgress(40, 'Initializing AR...');
      await this.arEngine.initialize();

      // Initialize quest manager
      this.updateLoadingProgress(60, 'Loading quests...');
      await this.questManager.initialize();

      // Set up event listeners
      this.updateLoadingProgress(80, 'Setting up interface...');
      this.setupEventListeners();

      // Load nearby quests
      const location = this.arEngine.getCurrentLocation();
      if (location.latitude && location.longitude) {
        await this.questManager.loadNearbyQuests(location.latitude, location.longitude);
      }

      // Hide loading screen
      this.updateLoadingProgress(100, 'Ready!');
      setTimeout(() => {
        this.hideLoadingScreen();
      }, 500);

      this.isInitialized = true;
      console.log('LifeQuest AR initialized successfully');

      // Track session start
      await apiClient.trackEvent('app', 'session_start', {
        sessionId: this.sessionId,
        userLevel: this.currentUser.level,
      });
    } catch (error) {
      console.error('Error initializing app:', error);
      this.showError('Failed to initialize application. Please try again.');
    }
  }

  /**
   * Set up event listeners
   */
  setupEventListeners() {
    // Bottom bar buttons
    document.getElementById('scan-btn')?.addEventListener('click', () => this.handleScan());
    document.getElementById('quests-btn')?.addEventListener('click', () => this.showQuests());
    document.getElementById('inventory-btn')?.addEventListener('click', () => this.showInventory());
    document.getElementById('social-btn')?.addEventListener('click', () => this.showSocial());

    // Menu button
    document.getElementById('menu-btn')?.addEventListener('click', () => this.showMenu());

    // Quest manager updates
    this.questManager.onUpdate((type, data) => {
      this.handleQuestUpdate(type, data);
    });

    // Update UI with user data
    this.updateUserUI();
  }

  /**
   * Update user UI
   */
  updateUserUI() {
    if (!this.currentUser) return;

    // Update avatar
    const avatarImg = document.getElementById('user-avatar');
    if (avatarImg) {
      avatarImg.src = this.currentUser.avatar_url || '/images/default-avatar.png';
    }

    // Update level
    const levelBadge = document.getElementById('user-level');
    if (levelBadge) {
      levelBadge.textContent = this.currentUser.level;
    }

    // Update XP
    const xpText = document.getElementById('user-xp');
    const xpFill = document.getElementById('xp-fill');
    if (xpText && xpFill) {
      xpText.textContent = `${this.currentUser.experience_points} XP`;

      // Calculate XP progress to next level
      const currentLevelXP = Math.pow(this.currentUser.level, 2) * 100;
      const nextLevelXP = Math.pow(this.currentUser.level + 1, 2) * 100;
      const progress = ((this.currentUser.experience_points - currentLevelXP) / (nextLevelXP - currentLevelXP)) * 100;
      xpFill.style.width = `${Math.min(100, Math.max(0, progress))}%`;
    }
  }

  /**
   * Handle scan button
   */
  async handleScan() {
    try {
      if (this.arEngine.isARSupported) {
        await this.arEngine.startARSession();
        this.showNotification('AR Session Started', 'Point your device at a surface to place objects');
      } else {
        this.showNotification('AR Not Supported', 'Your device does not support AR features', 'warning');
      }
    } catch (error) {
      console.error('Error starting AR session:', error);
      this.showNotification('AR Error', 'Failed to start AR session', 'error');
    }
  }

  /**
   * Show quests modal
   */
  async showQuests() {
    const nearbyQuests = this.questManager.getNearbyQuests();
    const activeQuests = this.questManager.getActiveQuests();

    // Build modal content
    let content = '<div class="quest-list">';

    if (activeQuests.length > 0) {
      content += '<h3>Active Quests</h3>';
      activeQuests.forEach(quest => {
        content += `
          <div class="quest-item" onclick="app.selectQuest('${quest.id}')">
            <h4>${quest.title}</h4>
            <p>${quest.description}</p>
            <div class="quest-meta">
              <span>Difficulty: ${quest.difficulty}</span>
              <span>XP: ${quest.experience_reward}</span>
            </div>
          </div>
        `;
      });
    }

    if (nearbyQuests.length > 0) {
      content += '<h3>Nearby Quests</h3>';
      nearbyQuests.forEach(quest => {
        content += `
          <div class="quest-item" onclick="app.selectQuest('${quest.id}')">
            <h4>${quest.title}</h4>
            <p>${quest.description}</p>
            <div class="quest-meta">
              <span>Distance: ${Math.round(quest.distance)}m</span>
              <span>Difficulty: ${quest.difficulty}</span>
            </div>
            <button onclick="app.startQuest('${quest.id}'); event.stopPropagation();">
              Start Quest
            </button>
          </div>
        `;
      });
    } else {
      content += '<p>No nearby quests found. Try moving to a different location!</p>';
    }

    content += '</div>';

    this.showModal('Available Quests', content);
  }

  /**
   * Show inventory modal
   */
  async showInventory() {
    try {
      const response = await apiClient.getUserInventory();
      const inventory = response.data.inventory;

      let content = '<div class="inventory-grid">';

      if (inventory.length > 0) {
        inventory.forEach(item => {
          content += `
            <div class="inventory-item ${item.is_equipped ? 'equipped' : ''}">
              <img src="${item.thumbnail_url}" alt="${item.name}">
              <h4>${item.name}</h4>
              <p>${item.rarity}</p>
              ${!item.is_equipped ? `<button onclick="app.equipItem('${item.ar_object_id}')">Equip</button>` : '<span class="equipped-badge">Equipped</span>'}
            </div>
          `;
        });
      } else {
        content += '<p>Your inventory is empty. Complete quests to earn items!</p>';
      }

      content += '</div>';

      this.showModal('Inventory', content);
    } catch (error) {
      console.error('Error loading inventory:', error);
      this.showError('Failed to load inventory');
    }
  }

  /**
   * Show social modal
   */
  async showSocial() {
    try {
      const response = await apiClient.getFriends();
      const friends = response.data.friends;

      let content = '<div class="friends-list">';

      if (friends.length > 0) {
        friends.forEach(friend => {
          const isOnline = friend.last_login && (Date.now() - new Date(friend.last_login).getTime() < 300000);
          content += `
            <div class="friend-item">
              <img src="${friend.avatar_url || '/images/default-avatar.png'}" alt="${friend.display_name}">
              <div class="friend-info">
                <h4>${friend.display_name}</h4>
                <span class="status ${isOnline ? 'online' : 'offline'}">
                  ${isOnline ? 'Online' : 'Offline'}
                </span>
              </div>
              <span class="level-badge">${friend.level}</span>
            </div>
          `;
        });
      } else {
        content += '<p>You have no friends yet. Search for players to add!</p>';
      }

      content += '</div>';

      this.showModal('Friends', content);
    } catch (error) {
      console.error('Error loading friends:', error);
      this.showError('Failed to load friends');
    }
  }

  /**
   * Show menu
   */
  showMenu() {
    const content = `
      <div class="menu-options">
        <button onclick="app.showSettings()">Settings</button>
        <button onclick="app.showProfile()">Profile</button>
        <button onclick="app.showAchievements()">Achievements</button>
        <button onclick="app.showLeaderboards()">Leaderboards</button>
        <button onclick="app.showStore()">Store</button>
        <button onclick="app.logout()">Logout</button>
      </div>
    `;

    this.showModal('Menu', content);
  }

  /**
   * Handle quest updates
   */
  handleQuestUpdate(type, data) {
    console.log('Quest update:', type, data);

    switch (type) {
      case 'nearbyQuestsLoaded':
        this.updateQuestRadar(data);
        break;

      case 'questStarted':
        this.showNotification('Quest Started', `${data.title} is now active!`);
        this.showQuestTracker(data);
        break;

      case 'questCompleted':
        this.showNotification('Quest Completed!', `You earned ${data.rewards.experience} XP!`, 'success');
        this.hideQuestTracker();
        this.updateUserUI();
        break;

      case 'questLocationReached':
        this.showNotification('Location Reached', `You're at the quest location!`, 'success');
        break;
    }
  }

  /**
   * Update quest radar
   */
  updateQuestRadar(quests) {
    // Implementation for radar visualization
    console.log('Updating radar with', quests.length, 'quests');
  }

  /**
   * Show quest tracker
   */
  showQuestTracker(quest) {
    const tracker = document.getElementById('quest-tracker');
    if (!tracker) return;

    document.getElementById('quest-title').textContent = quest.title;
    document.getElementById('quest-description').textContent = quest.description;

    tracker.classList.remove('hidden');
  }

  /**
   * Hide quest tracker
   */
  hideQuestTracker() {
    document.getElementById('quest-tracker')?.classList.add('hidden');
  }

  /**
   * Show modal
   */
  showModal(title, content) {
    const modal = document.getElementById('modal-container');
    if (!modal) return;

    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-content').innerHTML = content;

    modal.classList.remove('hidden');
  }

  /**
   * Hide modal
   */
  hideModal() {
    document.getElementById('modal-container')?.classList.add('hidden');
  }

  /**
   * Show notification
   */
  showNotification(title, message, type = 'info') {
    const toast = document.getElementById('notification-toast');
    if (!toast) return;

    toast.querySelector('.notification-title').textContent = title;
    toast.querySelector('.notification-message').textContent = message;

    toast.classList.remove('hidden');

    setTimeout(() => {
      toast.classList.add('hidden');
    }, 3000);
  }

  /**
   * Show error
   */
  showError(message) {
    this.showNotification('Error', message, 'error');
  }

  /**
   * Update loading progress
   */
  updateLoadingProgress(percent, message) {
    const fill = document.getElementById('progress-fill');
    const msg = document.querySelector('.loading-message');

    if (fill) fill.style.width = `${percent}%`;
    if (msg) msg.textContent = message;
  }

  /**
   * Hide loading screen
   */
  hideLoadingScreen() {
    const loadingScreen = document.getElementById('loading-screen');
    const arView = document.getElementById('ar-view');

    if (loadingScreen) loadingScreen.classList.add('hidden');
    if (arView) arView.classList.remove('hidden');
  }

  /**
   * Logout
   */
  async logout() {
    try {
      await apiClient.logout();
      window.location.href = '/login.html';
    } catch (error) {
      console.error('Logout error:', error);
    }
  }
}

// Initialize app when DOM is ready
const app = new LifeQuestApp();
window.app = app; // Make accessible globally for onclick handlers

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => app.initialize());
} else {
  app.initialize();
}

export default app;
