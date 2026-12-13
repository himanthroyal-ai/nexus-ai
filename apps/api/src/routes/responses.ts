import { ErrorEnvelopeSchema } from '@nexus/shared';

export const errorContent = { 'application/json': { schema: ErrorEnvelopeSchema } } as const;

/** OpenAPI security requirement for routes behind requireUser(). */
export const BEARER = [{ bearerAuth: [] }];

/** Error responses every signed-in route can return. */
export const SIGNED_IN_ERRORS = {
  400: { description: 'The request is invalid.', content: errorContent },
  401: {
    description: 'Missing, expired or invalid access token.',
    content: errorContent,
  },
  503: {
    description: 'A service the API depends on is unavailable; retry later.',
    content: errorContent,
  },
} as const;

export const NOT_FOUND = {
  404: {
    description: 'Not found. Other users’ items are reported the same way.',
    content: errorContent,
  },
} as const;

export const FORBIDDEN = {
  403: { description: 'The request was refused.', content: errorContent },
} as const;

export const UNKNOWN_MODEL = 'That model isn’t available here. Choose another, or Auto.';

/** A model choice the server doesn't know. */
export const BAD_MODEL = {
  400: { description: 'The request is invalid, or names an unknown model.', content: errorContent },
} as const;

/** Why a turn may not start. */
export const TURN_REFUSALS = {
  403: { description: 'The account has not finished onboarding.', content: errorContent },
  409: {
    description: 'An answer is still being written in this conversation.',
    content: errorContent,
  },
  413: { description: 'The message is too long for the model.', content: errorContent },
  429: {
    description: 'Messages came too quickly, or today’s free messages are used up.',
    content: errorContent,
  },
} as const;

/** Why an answer's task may not carry on. */
export const RUN_REFUSALS = {
  400: {
    description: 'The request is invalid, or the task waits for a decision and none was given.',
    content: errorContent,
  },
  409: {
    description:
      'An answer is being written in this conversation, or the task isn’t waiting for this.',
    content: errorContent,
  },
  429: { description: 'Requests came too quickly.', content: errorContent },
} as const;
