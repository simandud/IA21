import mongoose, { Schema, Document } from 'mongoose';

export interface IGameSession extends Document {
  userId: string;
  sessionId: string;
  deviceInfo: {
    deviceType: string;
    os: string;
    browser: string;
    arCapabilities: {
      hasWebXR: boolean;
      hasGeolocation: boolean;
      hasCamera: boolean;
      hasGyroscope: boolean;
    };
  };
  startTime: Date;
  endTime?: Date;
  duration?: number; // seconds
  currentLocation: {
    type: string;
    coordinates: [number, number];
  };
  locationHistory: Array<{
    timestamp: Date;
    location: {
      type: string;
      coordinates: [number, number];
    };
    accuracy: number;
  }>;
  activeQuests: Array<{
    questId: string;
    startedAt: Date;
    currentStep: number;
    stateData: Record<string, any>;
  }>;
  visitedLocations: Array<{
    placeId: string;
    placeName: string;
    location: {
      type: string;
      coordinates: [number, number];
    };
    visitedAt: Date;
    duration: number;
  }>;
  arInteractions: Array<{
    objectId: string;
    interactionType: string; // view, tap, scan, collect
    timestamp: Date;
    location: {
      type: string;
      coordinates: [number, number];
    };
    metadata: Record<string, any>;
  }>;
  performance: {
    fps: number[];
    loadTimes: Record<string, number>;
    errors: Array<{
      type: string;
      message: string;
      stack?: string;
      timestamp: Date;
    }>;
    networkStats: {
      requests: number;
      totalData: number; // bytes
      avgLatency: number; // ms
    };
  };
  achievements: Array<{
    achievementId: string;
    unlockedAt: Date;
  }>;
  itemsCollected: Array<{
    itemId: string;
    timestamp: Date;
  }>;
  socialInteractions: Array<{
    type: string; // chat, trade, cooperative_quest
    withUserId: string;
    timestamp: Date;
    data: Record<string, any>;
  }>;
  monetizationEvents: Array<{
    eventType: string; // view_store, view_item, purchase_attempt, purchase_complete
    itemType?: string;
    itemId?: string;
    amount?: number;
    timestamp: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const GameSessionSchema: Schema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    sessionId: { type: String, required: true, unique: true, index: true },
    deviceInfo: {
      deviceType: { type: String },
      os: { type: String },
      browser: { type: String },
      arCapabilities: {
        hasWebXR: { type: Boolean, default: false },
        hasGeolocation: { type: Boolean, default: false },
        hasCamera: { type: Boolean, default: false },
        hasGyroscope: { type: Boolean, default: false },
      },
    },
    startTime: { type: Date, default: Date.now, index: true },
    endTime: { type: Date },
    duration: { type: Number },
    currentLocation: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], required: true },
    },
    locationHistory: [
      {
        timestamp: { type: Date, required: true },
        location: {
          type: { type: String, enum: ['Point'], default: 'Point' },
          coordinates: { type: [Number], required: true },
        },
        accuracy: { type: Number },
      },
    ],
    activeQuests: [
      {
        questId: { type: String, required: true },
        startedAt: { type: Date, default: Date.now },
        currentStep: { type: Number, default: 0 },
        stateData: { type: Schema.Types.Mixed, default: {} },
      },
    ],
    visitedLocations: [
      {
        placeId: { type: String },
        placeName: { type: String },
        location: {
          type: { type: String, enum: ['Point'], default: 'Point' },
          coordinates: { type: [Number], required: true },
        },
        visitedAt: { type: Date, default: Date.now },
        duration: { type: Number },
      },
    ],
    arInteractions: [
      {
        objectId: { type: String, required: true },
        interactionType: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        location: {
          type: { type: String, enum: ['Point'], default: 'Point' },
          coordinates: { type: [Number] },
        },
        metadata: { type: Schema.Types.Mixed },
      },
    ],
    performance: {
      fps: [{ type: Number }],
      loadTimes: { type: Schema.Types.Mixed, default: {} },
      errors: [
        {
          type: { type: String },
          message: { type: String },
          stack: { type: String },
          timestamp: { type: Date, default: Date.now },
        },
      ],
      networkStats: {
        requests: { type: Number, default: 0 },
        totalData: { type: Number, default: 0 },
        avgLatency: { type: Number, default: 0 },
      },
    },
    achievements: [
      {
        achievementId: { type: String, required: true },
        unlockedAt: { type: Date, default: Date.now },
      },
    ],
    itemsCollected: [
      {
        itemId: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
      },
    ],
    socialInteractions: [
      {
        type: { type: String, required: true },
        withUserId: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        data: { type: Schema.Types.Mixed },
      },
    ],
    monetizationEvents: [
      {
        eventType: { type: String, required: true },
        itemType: { type: String },
        itemId: { type: String },
        amount: { type: Number },
        timestamp: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

GameSessionSchema.index({ currentLocation: '2dsphere' });
GameSessionSchema.index({ 'locationHistory.location': '2dsphere' });
GameSessionSchema.index({ startTime: -1 });
GameSessionSchema.index({ userId: 1, startTime: -1 });

export default mongoose.model<IGameSession>('GameSession', GameSessionSchema);
