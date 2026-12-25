import { serviceConfiguration, transforms, variable } from '@utils/config';

/** The models a translation can be written with, by OpenRouter ID. */
export const AI_SUBTITLES_MODELS = [
  'openai/gpt-6-luna',
  'deepseek/deepseek-v4.1-flash-1214',
] as const;

export type AiSubtitlesModel = (typeof AI_SUBTITLES_MODELS)[number];

export const aiSubtitlesConfigurationDefinition = serviceConfiguration({
  name: 'AI subtitles',
  description:
    'Translate English subtitles of movies and TV episodes into Italian or Lithuanian while you watch. A translation starts only when a viewer chooses an AI track. The subtitle text and the title, synopsis and character names are then sent to OpenRouter and the model provider it uses.',
  variables: {
    OPENROUTER_API_KEY: variable({
      label: 'OpenRouter key',
      description:
        'The API key translations are billed to. Setting it turns AI subtitles on; without it, no AI tracks are offered. It is never exposed to viewers.',
      required: false,
      password: true,
      link: 'https://openrouter.ai/settings/keys',
      linkLabel: 'Create an OpenRouter key',
    }),
    AI_SUBTITLES_MODEL: variable({
      label: 'Translation model',
      description:
        'The model that writes the translation. Ranges already translated with another model are kept, and used again when you switch back. DeepSeek V4.1 Flash always works out who is speaking.',
      options: {
        'openai/gpt-6-luna': 'about $0.07 per film',
        'deepseek/deepseek-v4.1-flash-1214': 'about $0.05 per film, shorter lines',
      },
      defaultValue: 'openai/gpt-6-luna',
      required: false,
      transform: transforms.enum({ values: AI_SUBTITLES_MODELS }),
    }),
    AI_SUBTITLES_MONTHLY_LIMIT: variable({
      label: 'Monthly spending limit (USD)',
      description:
        'New translations stop once this much was spent in a calendar month (UTC). Finished translations stay available.',
      defaultValue: '5',
      required: false,
      transform: transforms.number({ min: 0 }),
    }),
  },
});
