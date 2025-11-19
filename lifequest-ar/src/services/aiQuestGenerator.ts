import OpenAI from 'openai';
import { logger } from '../utils/logger';
import { ApplicationError } from '../middleware/errorHandler';
import QuestContent from '../models/mongodb/QuestContent';
import UserPreferences from '../models/mongodb/UserPreferences';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export interface QuestGenerationParams {
  userId: string;
  location: {
    latitude: number;
    longitude: number;
    placeName?: string;
  };
  personalityType?: string;
  difficulty?: string;
  questType?: string;
  brandContext?: {
    brandId: string;
    brandName: string;
    productInfo: string;
  };
}

export interface GeneratedQuest {
  title: string;
  description: string;
  storyContext: string;
  narrative: {
    introduction: string;
    challenges: Array<{
      step: number;
      description: string;
      hint: string;
    }>;
    conclusion: string;
  };
  interactiveElements: Array<{
    type: string;
    config: any;
  }>;
  estimatedDuration: number;
}

class AIQuestGeneratorService {
  /**
   * Generate a personalized quest using AI
   */
  async generateQuest(params: QuestGenerationParams): Promise<GeneratedQuest> {
    try {
      logger.info(`Generating AI quest for user ${params.userId}`);

      // Get user preferences
      const userPrefs = await UserPreferences.findOne({ userId: params.userId });

      // Determine personality type
      const personalityType = params.personalityType || userPrefs?.personalityProfile?.dominantTrait || 'adventurer';

      // Build AI prompt
      const prompt = this.buildQuestPrompt(params, personalityType, userPrefs);

      // Call OpenAI API
      const completion = await openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4-turbo-preview',
        messages: [
          {
            role: 'system',
            content: this.getSystemPrompt(personalityType),
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        temperature: parseFloat(process.env.OPENAI_TEMPERATURE || '0.7'),
        max_tokens: parseInt(process.env.OPENAI_MAX_TOKENS || '2000'),
        response_format: { type: 'json_object' },
      });

      const responseContent = completion.choices[0]?.message?.content;

      if (!responseContent) {
        throw new ApplicationError('Failed to generate quest content', 500);
      }

      const generatedContent = JSON.parse(responseContent);

      // Validate and structure the response
      const quest = this.validateAndStructureQuest(generatedContent, params);

      logger.info(`Successfully generated quest: ${quest.title}`);

      return quest;
    } catch (error) {
      logger.error('Error generating AI quest:', error);
      throw new ApplicationError('Failed to generate quest', 500);
    }
  }

  /**
   * Generate multiple quest options for user to choose from
   */
  async generateQuestOptions(params: QuestGenerationParams, count: number = 3): Promise<GeneratedQuest[]> {
    const quests: GeneratedQuest[] = [];

    for (let i = 0; i < count; i++) {
      const quest = await this.generateQuest({
        ...params,
        difficulty: this.rotateDifficulty(params.difficulty, i),
      });
      quests.push(quest);
    }

    return quests;
  }

  /**
   * Adapt existing quest to user's personality
   */
  async adaptQuestToPersonality(questId: string, personalityType: string): Promise<any> {
    try {
      const questContent = await QuestContent.findOne({ questId });

      if (!questContent) {
        throw new ApplicationError('Quest content not found', 404);
      }

      // Check if adaptation already exists
      const existingAdaptation = questContent.userPersonalityAdaptations.find(
        (a) => a.personalityType === personalityType
      );

      if (existingAdaptation) {
        return existingAdaptation.adaptedContent;
      }

      // Generate adaptation using AI
      const prompt = `Adapt the following quest to suit a ${personalityType} personality type:

      Title: ${questContent.generatedNarrative.introduction}

      Original challenges:
      ${JSON.stringify(questContent.generatedNarrative.challenges, null, 2)}

      Provide an adapted version that emphasizes ${this.getPersonalityTraits(personalityType)} traits.
      Return as JSON with structure: { narrative, focusPoints, recommendedApproach }`;

      const completion = await openai.chat.completions.create({
        model: 'gpt-4-turbo-preview',
        messages: [
          {
            role: 'system',
            content: this.getSystemPrompt(personalityType),
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        temperature: 0.7,
        response_format: { type: 'json_object' },
      });

      const adaptedContent = JSON.parse(completion.choices[0]?.message?.content || '{}');

      // Save adaptation
      questContent.userPersonalityAdaptations.push({
        personalityType,
        adaptedContent,
      });

      await questContent.save();

      return adaptedContent;
    } catch (error) {
      logger.error('Error adapting quest to personality:', error);
      throw error;
    }
  }

  /**
   * Build the quest generation prompt
   */
  private buildQuestPrompt(
    params: QuestGenerationParams,
    personalityType: string,
    userPrefs: any
  ): string {
    let prompt = `Generate an engaging location-based AR quest for the following context:

Location: ${params.location.placeName || 'Unknown location'}
Coordinates: ${params.location.latitude}, ${params.location.longitude}
Personality Type: ${personalityType}
Difficulty: ${params.difficulty || 'medium'}
Quest Type: ${params.questType || 'exploration'}

User Preferences:
${userPrefs ? `
- Preferred Themes: ${userPrefs.aiPersonalization?.preferredThemes?.join(', ') || 'Any'}
- Avoided Themes: ${userPrefs.aiPersonalization?.avoidedThemes?.join(', ') || 'None'}
- Narrative Complexity: ${userPrefs.aiPersonalization?.narrativeComplexity || 'moderate'}
- Creativity Level: ${userPrefs.aiPersonalization?.creativityLevel || 70}
` : 'None specified'}
`;

    if (params.brandContext) {
      prompt += `
Brand Integration:
- Brand: ${params.brandContext.brandName}
- Product Info: ${params.brandContext.productInfo}
- Integration should be natural and non-intrusive
`;
    }

    prompt += `
Generate a quest with:
1. An engaging title
2. A compelling description
3. Rich story context that fits the personality type
4. A narrative with introduction, 3-5 challenges, and conclusion
5. Interactive elements (puzzles, AR scans, photo challenges, etc.)
6. Estimated duration in minutes

Return the response as a JSON object with the following structure:
{
  "title": "Quest Title",
  "description": "Brief description",
  "storyContext": "Full story background",
  "narrative": {
    "introduction": "Opening narrative",
    "challenges": [
      {
        "step": 1,
        "description": "Challenge description",
        "hint": "Helpful hint"
      }
    ],
    "conclusion": "Ending narrative"
  },
  "interactiveElements": [
    {
      "type": "puzzle|ar_scan|photo_challenge|riddle",
      "config": {
        "instructions": "What to do",
        "solution": "Expected solution"
      }
    }
  ],
  "estimatedDuration": 30
}`;

    return prompt;
  }

  /**
   * Get system prompt based on personality type
   */
  private getSystemPrompt(personalityType: string): string {
    const basePrompt = 'You are an expert game designer specializing in location-based AR quests. You create engaging, immersive experiences that blend real-world exploration with fantasy narratives.';

    const personalityPrompts: Record<string, string> = {
      adventurer: `${basePrompt} For adventurer personalities, emphasize action, exploration, physical challenges, discovery, and excitement. Include elements of risk, reward, and achievement.`,
      strategist: `${basePrompt} For strategist personalities, emphasize planning, problem-solving, logical puzzles, resource management, and tactical decision-making. Include complex challenges that require analysis.`,
      storyteller: `${basePrompt} For storyteller personalities, emphasize rich narratives, character development, emotional journeys, lore discovery, and meaningful choices. Create deep, immersive stories.`,
    };

    return personalityPrompts[personalityType] || basePrompt;
  }

  /**
   * Get personality traits description
   */
  private getPersonalityTraits(personalityType: string): string {
    const traits: Record<string, string> = {
      adventurer: 'action-oriented, exploration-focused, and achievement-driven',
      strategist: 'analytical, tactical, and problem-solving',
      storyteller: 'narrative-driven, emotionally engaging, and lore-rich',
    };

    return traits[personalityType] || 'balanced';
  }

  /**
   * Rotate difficulty for variety
   */
  private rotateDifficulty(baseDifficulty: string | undefined, index: number): string {
    const difficulties = ['easy', 'medium', 'hard'];
    const baseIndex = difficulties.indexOf(baseDifficulty || 'medium');
    const newIndex = (baseIndex + index) % difficulties.length;
    return difficulties[newIndex];
  }

  /**
   * Validate and structure the generated quest
   */
  private validateAndStructureQuest(generatedContent: any, params: QuestGenerationParams): GeneratedQuest {
    // Ensure all required fields are present
    const quest: GeneratedQuest = {
      title: generatedContent.title || 'Untitled Quest',
      description: generatedContent.description || '',
      storyContext: generatedContent.storyContext || '',
      narrative: {
        introduction: generatedContent.narrative?.introduction || '',
        challenges: generatedContent.narrative?.challenges || [],
        conclusion: generatedContent.narrative?.conclusion || '',
      },
      interactiveElements: generatedContent.interactiveElements || [],
      estimatedDuration: generatedContent.estimatedDuration || 30,
    };

    // Validate challenges
    if (quest.narrative.challenges.length === 0) {
      throw new ApplicationError('Generated quest has no challenges', 500);
    }

    return quest;
  }

  /**
   * Save generated quest content to database
   */
  async saveQuestContent(questId: string, generatedQuest: GeneratedQuest, params: QuestGenerationParams): Promise<void> {
    try {
      const questContent = new QuestContent({
        questId,
        generatedNarrative: {
          introduction: generatedQuest.narrative.introduction,
          challenges: generatedQuest.narrative.challenges.map((c: any) => ({
            step: c.step,
            description: c.description,
            hint: c.hint,
          })),
          conclusion: generatedQuest.narrative.conclusion,
        },
        dialogues: [],
        aiGenerationMetadata: {
          model: process.env.OPENAI_MODEL || 'gpt-4-turbo-preview',
          prompt: JSON.stringify(params),
          temperature: parseFloat(process.env.OPENAI_TEMPERATURE || '0.7'),
          generatedAt: new Date(),
          regenerationCount: 0,
        },
        userPersonalityAdaptations: [],
        interactiveElements: generatedQuest.interactiveElements,
        mediaAssets: {
          images: [],
          videos: [],
          audio: [],
          arModels: [],
        },
        dynamicVariables: {},
        brandIntegration: params.brandContext ? {
          brandId: params.brandContext.brandId,
          productPlacements: [],
          sponsoredContent: {},
        } : undefined,
      });

      await questContent.save();
      logger.info(`Quest content saved for quest ${questId}`);
    } catch (error) {
      logger.error('Error saving quest content:', error);
      throw error;
    }
  }
}

export default new AIQuestGeneratorService();
