import Joi from 'joi';

const mailFields = [
  'EMAIL_USER', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI', 'GOOGLE_REFRESH_TOKEN',
];

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().port().default(8000),
  MONGODB_URI: Joi.string().pattern(/^mongodb(?:\+srv)?:\/\/[^\s]+$/).required(),
  JWT_SECRET: Joi.string().min(32).pattern(/^(?!\d+$)(?!<).+/).required(),
  JWT_EXPIRES_IN: Joi.string().pattern(/^(?:[1-9]|[12]\d|30)m$/).default('30m'),
  CORS_ORIGINS: Joi.string().required().custom((value: string, helpers) => {
    try {
      return [...new Set(value.split(',').map((entry) => {
        const url = new URL(entry.trim());
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
            url.pathname !== '/' || url.search || url.hash) {
          throw new Error('Invalid origin');
        }
        return url.origin;
      }))].join(',');
    } catch {
      return helpers.error('any.invalid');
    }
  }),
  EMAIL_USER: Joi.string().email({ tlds: { allow: false } }),
  GOOGLE_CLIENT_ID: Joi.string().pattern(/^[^<>\s]+$/),
  GOOGLE_CLIENT_SECRET: Joi.string().pattern(/^[^<>\s]+$/),
  GOOGLE_REDIRECT_URI: Joi.string().uri({ scheme: ['https', 'http'] }),
  GOOGLE_REFRESH_TOKEN: Joi.string().pattern(/^[^<>\s]+$/),
}).unknown(true).and(...mailFields);

export function validateEnvironment(env: Record<string, unknown>) {
  const { error, value } = schema.validate(env, { abortEarly: false });
  if (error) {
    // Joi's default messages can contain the actual invalid input.
    const invalid = error.details.map(({ path, type }) => `${path.join('.') || 'mail'} (${type})`);
    throw new Error(`Invalid environment settings: ${invalid.join(', ')}`);
  }
  if (value.NODE_ENV === 'production' && !value.EMAIL_USER) {
    throw new Error('Production requires Gmail OAuth configuration');
  }
  return value;
}
