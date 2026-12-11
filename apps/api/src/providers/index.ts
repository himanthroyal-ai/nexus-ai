import { AppError, type ChatModel } from '@nexus/core';
import { groqChatModel, groqSideModel } from './groq';
import { scriptedModel } from './scripted';

/** The models a turn uses. Phase 4 replaces this choice with the router (ARCHITECTURE §7). */
export interface ChatModels {
  /** Writes the answer. */
  readonly chat: ChatModel;
  /** Side tasks such as titles and summaries: the cheapest capable model. */
  readonly side: ChatModel;
}

/**
 * The offline test model when CHAT_MODEL=scripted in development or tests; otherwise Groq, when
 * its key is set. A deployment with neither can't chat, and says so.
 */
export function chatModels(env: Cloudflare.Env): ChatModels {
  if (env.CHAT_MODEL === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      // A misconfiguration, never the caller's fault: logged as a 500.
      throw new Error('CHAT_MODEL=scripted is refused outside development and tests');
    }
    return { chat: scriptedModel(), side: scriptedModel({ role: 'side' }) };
  }
  if (!env.GROQ_API_KEY) {
    throw new AppError('provider_unavailable', 'No AI model is set up on this server yet.');
  }
  return { chat: groqChatModel(env.GROQ_API_KEY), side: groqSideModel(env.GROQ_API_KEY) };
}
