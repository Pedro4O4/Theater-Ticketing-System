import Joi from 'joi';

const mailFields = [
  'EMAIL_USER',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'GOOGLE_REFRESH_TOKEN',
];

const schema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(8000),
  MONGODB_URI: Joi.string()
    .pattern(/^mongodb(?:\+srv)?:\/\/[^\s]+$/)
    .required(),
  JWT_SECRET: Joi.string()
    .min(32)
    .pattern(/^(?!\d+$)(?!<).+/)
    .required(),
  JWT_EXPIRES_IN: Joi.string()
    .pattern(/^[1-9]\d*(?:s|m|h|d)$/)
    .custom((value: string) => {
      // Accept existing deployment settings while keeping sessions at most 30 minutes.
      const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
      const seconds = Number(value.slice(0, -1)) * units[value.slice(-1)];
      return seconds > 1800 ? '30m' : value;
    })
    .default('30m'),
  CORS_ORIGINS: Joi.string()
    .required()
    .custom((value: string, helpers) => {
      try {
        return [
          ...new Set(
            value.split(',').map((entry) => {
              const url = new URL(entry.trim());
              if (
                !['http:', 'https:'].includes(url.protocol) ||
                url.username ||
                url.password ||
                url.pathname !== '/' ||
                url.search ||
                url.hash
              ) {
                throw new Error('Invalid origin');
              }
              return url.origin;
            }),
          ),
        ].join(',');
      } catch {
        return helpers.error('any.invalid');
      }
    }),
  EMAIL_USER: Joi.string().email({ tlds: { allow: false } }),
  GOOGLE_CLIENT_ID: Joi.string().pattern(/^[^<>\s]+$/),
  GOOGLE_CLIENT_SECRET: Joi.string().pattern(/^[^<>\s]+$/),
  GOOGLE_REDIRECT_URI: Joi.string().uri({ scheme: ['https', 'http'] }),
  GOOGLE_REFRESH_TOKEN: Joi.string().pattern(/^[^<>\s]+$/),
})
  .unknown(true)
  .and(...mailFields);

export function validateEnvironment(
  env: Record<string, unknown>,
): Record<string, unknown> {
  const settings = { ...env };
  // Older deployments used these names. An explicit CORS_ORIGINS always wins,
  // including invalid values, so a bad allow-list cannot silently fall back.
  if (settings.CORS_ORIGINS === undefined) {
    const legacy = [settings.CLIENT_ORIGIN, settings.CLIENT_ORIGINS].filter(
      (entry) => entry !== undefined,
    );
    if (legacy.length && legacy.every((entry) => typeof entry === 'string')) {
      settings.CORS_ORIGINS = legacy.join(',');
    }
  }
  const { error, value } = schema.validate(settings, { abortEarly: false });
  if (error) {
    // Joi's default messages can contain the actual invalid input.
    const invalid = error.details.map(
      ({ path, type }) => `${path.join('.') || 'mail'} (${type})`,
    );
    throw new Error(`Invalid environment settings: ${invalid.join(', ')}`);
  }
  if (value.NODE_ENV === 'production' && !value.EMAIL_USER) {
    throw new Error('Production requires Gmail OAuth configuration');
  }
  return value as Record<string, unknown>;
}
