import type { ProjectIdsInput } from './project-ids-input.interface';
import type { BotIdentityInput } from './bot-identity-input.interface';
import type { MessagingIntegrationInput } from './messaging-integration-input.interface';

/** Every field the Integration form can submit. */
export type IntegrationInput = {
  name: string;
  webhookUrl?: string;
  projectIds: ProjectIdsInput;
} & BotIdentityInput &
  MessagingIntegrationInput;
