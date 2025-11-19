import mongoose, { Schema, Document } from 'mongoose';

export interface IQuestContent extends Document {
  questId: string;
  generatedNarrative: {
    introduction: string;
    challenges: Array<{
      step: number;
      description: string;
      hint: string;
      location?: {
        type: string;
        coordinates: [number, number];
      };
    }>;
    conclusion: string;
    alternateEndings?: string[];
  };
  dialogues: Array<{
    character: string;
    text: string;
    conditions?: Record<string, any>;
    audioUrl?: string;
  }>;
  aiGenerationMetadata: {
    model: string;
    prompt: string;
    temperature: number;
    generatedAt: Date;
    regenerationCount: number;
  };
  userPersonalityAdaptations: Array<{
    personalityType: string;
    adaptedContent: Record<string, any>;
  }>;
  interactiveElements: Array<{
    type: string; // puzzle, riddle, ar_scan, photo_challenge
    config: Record<string, any>;
    solution?: string;
  }>;
  mediaAssets: {
    images: string[];
    videos: string[];
    audio: string[];
    arModels: string[];
  };
  dynamicVariables: Record<string, any>;
  weatherDependencies?: Array<{
    condition: string;
    contentModification: Record<string, any>;
  }>;
  timeDependencies?: Array<{
    timeRange: string;
    contentModification: Record<string, any>;
  }>;
  brandIntegration?: {
    brandId: string;
    productPlacements: Array<{
      location: string;
      type: string;
      asset: string;
    }>;
    sponsoredContent: Record<string, any>;
  };
  createdAt: Date;
  updatedAt: Date;
}

const QuestContentSchema: Schema = new Schema(
  {
    questId: { type: String, required: true, unique: true, index: true },
    generatedNarrative: {
      introduction: { type: String, required: true },
      challenges: [
        {
          step: { type: Number, required: true },
          description: { type: String, required: true },
          hint: { type: String },
          location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: { type: [Number], default: [0, 0] },
          },
        },
      ],
      conclusion: { type: String, required: true },
      alternateEndings: [{ type: String }],
    },
    dialogues: [
      {
        character: { type: String, required: true },
        text: { type: String, required: true },
        conditions: { type: Schema.Types.Mixed },
        audioUrl: { type: String },
      },
    ],
    aiGenerationMetadata: {
      model: { type: String, required: true },
      prompt: { type: String, required: true },
      temperature: { type: Number, default: 0.7 },
      generatedAt: { type: Date, default: Date.now },
      regenerationCount: { type: Number, default: 0 },
    },
    userPersonalityAdaptations: [
      {
        personalityType: {
          type: String,
          enum: ['adventurer', 'strategist', 'storyteller'],
        },
        adaptedContent: { type: Schema.Types.Mixed },
      },
    ],
    interactiveElements: [
      {
        type: {
          type: String,
          enum: ['puzzle', 'riddle', 'ar_scan', 'photo_challenge', 'location_check'],
        },
        config: { type: Schema.Types.Mixed, required: true },
        solution: { type: String },
      },
    ],
    mediaAssets: {
      images: [{ type: String }],
      videos: [{ type: String }],
      audio: [{ type: String }],
      arModels: [{ type: String }],
    },
    dynamicVariables: { type: Schema.Types.Mixed, default: {} },
    weatherDependencies: [
      {
        condition: { type: String },
        contentModification: { type: Schema.Types.Mixed },
      },
    ],
    timeDependencies: [
      {
        timeRange: { type: String },
        contentModification: { type: Schema.Types.Mixed },
      },
    ],
    brandIntegration: {
      brandId: { type: String },
      productPlacements: [
        {
          location: { type: String },
          type: { type: String },
          asset: { type: String },
        },
      ],
      sponsoredContent: { type: Schema.Types.Mixed },
    },
  },
  { timestamps: true }
);

QuestContentSchema.index({ 'generatedNarrative.challenges.location': '2dsphere' });
QuestContentSchema.index({ 'aiGenerationMetadata.generatedAt': -1 });

export default mongoose.model<IQuestContent>('QuestContent', QuestContentSchema);
