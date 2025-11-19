import mongoose, { Schema, Document } from 'mongoose';

export interface IUserPreferences extends Document {
  userId: string;
  gameplayPreferences: {
    difficulty: string;
    questTypes: string[];
    preferredPlayTimes: Array<{
      dayOfWeek: number; // 0-6
      startHour: number;
      endHour: number;
    }>;
    maxTravelDistance: number; // meters
    enableMultiplayer: boolean;
    autoAcceptFriendRequests: boolean;
  };
  personalityProfile: {
    assessmentVersion: number;
    dominantTrait: string;
    traitScores: {
      adventurer: number;
      strategist: number;
      storyteller: number;
    };
    playStyle: string[];
    favoriteQuestTypes: string[];
    learningRate: number; // How quickly preferences adapt
  };
  arPreferences: {
    modelQuality: string; // low, medium, high, ultra
    enableSoundEffects: boolean;
    enableVoiceActing: boolean;
    enableHapticFeedback: boolean;
    brightnessAdjustment: number;
    arUiScale: number;
  };
  privacySettings: {
    shareLocationWithFriends: boolean;
    showOnlineStatus: boolean;
    allowStrangerMultiplayer: boolean;
    dataCollection: {
      analytics: boolean;
      personalization: boolean;
      marketing: boolean;
    };
  };
  notificationPreferences: {
    newQuestsNearby: boolean;
    friendActivity: boolean;
    achievementsUnlocked: boolean;
    specialEvents: boolean;
    brandOffers: boolean;
    quietHours: {
      enabled: boolean;
      startHour: number;
      endHour: number;
    };
  };
  contentFilters: {
    hideCompletedQuests: boolean;
    minQuestDifficulty: string;
    maxQuestDifficulty: string;
    excludeQuestTypes: string[];
    onlyShowPremiumContent: boolean;
    languagePreference: string;
  };
  accessibilitySettings: {
    fontSize: string;
    highContrast: boolean;
    colorBlindMode: string;
    reduceMotion: boolean;
    screenReaderSupport: boolean;
    subtitlesEnabled: boolean;
    audioDescriptions: boolean;
  };
  marketingPreferences: {
    emailMarketing: boolean;
    pushMarketing: boolean;
    smsMarketing: boolean;
    interestedCategories: string[];
    excludedBrands: string[];
  };
  aiPersonalization: {
    enableAIQuestGeneration: boolean;
    creativityLevel: number; // 0-100
    narrativeComplexity: string;
    preferredThemes: string[];
    avoidedThemes: string[];
    characterPreferences: {
      preferredGenders: string[];
      preferredAgeRanges: string[];
      preferredArchetypes: string[];
    };
  };
  behavioralData: {
    averageSessionDuration: number;
    peakPlayHours: number[];
    questCompletionRate: number;
    averageQuestDuration: number;
    socialEngagementScore: number;
    spendingPatterns: {
      averageMonthlySpend: number;
      preferredPricePoints: number[];
      mostPurchasedCategories: string[];
    };
    locationPatterns: Array<{
      locationName: string;
      coordinates: [number, number];
      visitFrequency: number;
    }>;
  };
  recommendations: {
    suggestedQuests: string[];
    suggestedArObjects: string[];
    suggestedFriends: string[];
    lastUpdated: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const UserPreferencesSchema: Schema = new Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    gameplayPreferences: {
      difficulty: {
        type: String,
        enum: ['easy', 'medium', 'hard', 'expert'],
        default: 'medium',
      },
      questTypes: [{ type: String }],
      preferredPlayTimes: [
        {
          dayOfWeek: { type: Number, min: 0, max: 6 },
          startHour: { type: Number, min: 0, max: 23 },
          endHour: { type: Number, min: 0, max: 23 },
        },
      ],
      maxTravelDistance: { type: Number, default: 5000 },
      enableMultiplayer: { type: Boolean, default: true },
      autoAcceptFriendRequests: { type: Boolean, default: false },
    },
    personalityProfile: {
      assessmentVersion: { type: Number, default: 1 },
      dominantTrait: {
        type: String,
        enum: ['adventurer', 'strategist', 'storyteller'],
      },
      traitScores: {
        adventurer: { type: Number, min: 0, max: 100, default: 50 },
        strategist: { type: Number, min: 0, max: 100, default: 50 },
        storyteller: { type: Number, min: 0, max: 100, default: 50 },
      },
      playStyle: [{ type: String }],
      favoriteQuestTypes: [{ type: String }],
      learningRate: { type: Number, min: 0, max: 1, default: 0.5 },
    },
    arPreferences: {
      modelQuality: {
        type: String,
        enum: ['low', 'medium', 'high', 'ultra'],
        default: 'high',
      },
      enableSoundEffects: { type: Boolean, default: true },
      enableVoiceActing: { type: Boolean, default: true },
      enableHapticFeedback: { type: Boolean, default: true },
      brightnessAdjustment: { type: Number, min: -50, max: 50, default: 0 },
      arUiScale: { type: Number, min: 0.5, max: 2, default: 1 },
    },
    privacySettings: {
      shareLocationWithFriends: { type: Boolean, default: true },
      showOnlineStatus: { type: Boolean, default: true },
      allowStrangerMultiplayer: { type: Boolean, default: false },
      dataCollection: {
        analytics: { type: Boolean, default: true },
        personalization: { type: Boolean, default: true },
        marketing: { type: Boolean, default: false },
      },
    },
    notificationPreferences: {
      newQuestsNearby: { type: Boolean, default: true },
      friendActivity: { type: Boolean, default: true },
      achievementsUnlocked: { type: Boolean, default: true },
      specialEvents: { type: Boolean, default: true },
      brandOffers: { type: Boolean, default: false },
      quietHours: {
        enabled: { type: Boolean, default: false },
        startHour: { type: Number, min: 0, max: 23, default: 22 },
        endHour: { type: Number, min: 0, max: 23, default: 8 },
      },
    },
    contentFilters: {
      hideCompletedQuests: { type: Boolean, default: true },
      minQuestDifficulty: { type: String, default: 'easy' },
      maxQuestDifficulty: { type: String, default: 'expert' },
      excludeQuestTypes: [{ type: String }],
      onlyShowPremiumContent: { type: Boolean, default: false },
      languagePreference: { type: String, default: 'en' },
    },
    accessibilitySettings: {
      fontSize: { type: String, enum: ['small', 'medium', 'large', 'xlarge'], default: 'medium' },
      highContrast: { type: Boolean, default: false },
      colorBlindMode: { type: String, enum: ['none', 'protanopia', 'deuteranopia', 'tritanopia'], default: 'none' },
      reduceMotion: { type: Boolean, default: false },
      screenReaderSupport: { type: Boolean, default: false },
      subtitlesEnabled: { type: Boolean, default: false },
      audioDescriptions: { type: Boolean, default: false },
    },
    marketingPreferences: {
      emailMarketing: { type: Boolean, default: true },
      pushMarketing: { type: Boolean, default: true },
      smsMarketing: { type: Boolean, default: false },
      interestedCategories: [{ type: String }],
      excludedBrands: [{ type: String }],
    },
    aiPersonalization: {
      enableAIQuestGeneration: { type: Boolean, default: true },
      creativityLevel: { type: Number, min: 0, max: 100, default: 70 },
      narrativeComplexity: {
        type: String,
        enum: ['simple', 'moderate', 'complex', 'epic'],
        default: 'moderate',
      },
      preferredThemes: [{ type: String }],
      avoidedThemes: [{ type: String }],
      characterPreferences: {
        preferredGenders: [{ type: String }],
        preferredAgeRanges: [{ type: String }],
        preferredArchetypes: [{ type: String }],
      },
    },
    behavioralData: {
      averageSessionDuration: { type: Number, default: 0 },
      peakPlayHours: [{ type: Number, min: 0, max: 23 }],
      questCompletionRate: { type: Number, min: 0, max: 100, default: 0 },
      averageQuestDuration: { type: Number, default: 0 },
      socialEngagementScore: { type: Number, min: 0, max: 100, default: 50 },
      spendingPatterns: {
        averageMonthlySpend: { type: Number, default: 0 },
        preferredPricePoints: [{ type: Number }],
        mostPurchasedCategories: [{ type: String }],
      },
      locationPatterns: [
        {
          locationName: { type: String },
          coordinates: { type: [Number] },
          visitFrequency: { type: Number, default: 0 },
        },
      ],
    },
    recommendations: {
      suggestedQuests: [{ type: String }],
      suggestedArObjects: [{ type: String }],
      suggestedFriends: [{ type: String }],
      lastUpdated: { type: Date, default: Date.now },
    },
  },
  { timestamps: true }
);

export default mongoose.model<IUserPreferences>('UserPreferences', UserPreferencesSchema);
