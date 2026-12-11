import { ErrorEnvelopeSchema } from '@nexus/shared';

const errorContent = { 'application/json': { schema: ErrorEnvelopeSchema } } as const;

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
