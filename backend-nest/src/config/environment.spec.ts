import { validateEnvironment } from './environment';

const base = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/config_test',
  JWT_SECRET: 'test-only-signing-key-not-for-production',
};

describe('deployment environment compatibility', () => {
  it('accepts legacy origin names, normalizes trailing slashes and removes duplicates', () => {
    const settings = validateEnvironment({
      ...base,
      CLIENT_ORIGIN: 'https://tickets.example/',
      CLIENT_ORIGINS: ' https://tickets.example/,http://localhost:3000',
      JWT_EXPIRES_IN: '7d',
    });
    expect(settings.CORS_ORIGINS).toBe(
      'https://tickets.example,http://localhost:3000',
    );
    expect(settings.JWT_EXPIRES_IN).toBe('30m');
  });

  it('does not add legacy origins to an explicit allow-list', () => {
    const settings = validateEnvironment({
      ...base,
      CORS_ORIGINS: 'https://current.example',
      CLIENT_ORIGIN: 'https://old.example',
    });
    expect(settings.CORS_ORIGINS).toBe('https://current.example');
  });

  it.each([
    '',
    '*',
    'https://tickets.example/path',
    'https://user:password@tickets.example',
  ])(
    'rejects invalid explicit origins instead of falling back: %s',
    (origin) => {
      expect(() =>
        validateEnvironment({
          ...base,
          CORS_ORIGINS: origin,
          CLIENT_ORIGIN: 'https://tickets.example',
        }),
      ).toThrow('CORS_ORIGINS');
    },
  );

  it('requires an allow-list and rejects wildcards in legacy settings', () => {
    expect(() => validateEnvironment(base)).toThrow('CORS_ORIGINS');
    expect(() => validateEnvironment({ ...base, CLIENT_ORIGIN: '*' })).toThrow(
      'CORS_ORIGINS',
    );
  });

  it.each(['15m', '60s', '30m'])('keeps a short expiry of %s', (expiry) => {
    expect(
      validateEnvironment({
        ...base,
        CORS_ORIGINS: 'https://tickets.example',
        JWT_EXPIRES_IN: expiry,
      }).JWT_EXPIRES_IN,
    ).toBe(expiry);
  });

  it.each(['31m', '2h', '7d', '1801s'])(
    'caps a legacy expiry of %s',
    (expiry) => {
      expect(
        validateEnvironment({
          ...base,
          CORS_ORIGINS: 'https://tickets.example',
          JWT_EXPIRES_IN: expiry,
        }).JWT_EXPIRES_IN,
      ).toBe('30m');
    },
  );

  it.each(['0m', '-1m', '7', 'invalid'])(
    'rejects malformed expiries: %s',
    (expiry) => {
      expect(() =>
        validateEnvironment({
          ...base,
          CORS_ORIGINS: 'https://tickets.example',
          JWT_EXPIRES_IN: expiry,
        }),
      ).toThrow('JWT_EXPIRES_IN');
    },
  );

  it('continues rejecting weak signing keys and redacts rejected values', () => {
    expect(() =>
      validateEnvironment({
        ...base,
        CLIENT_ORIGIN: 'https://tickets.example',
        JWT_SECRET: '1234',
        JWT_EXPIRES_IN: '7d',
      }),
    ).toThrow('JWT_SECRET');
    try {
      validateEnvironment({
        ...base,
        CORS_ORIGINS: 'https://user:private-test-value@tickets.example',
      });
    } catch (error) {
      expect((error as Error).message).not.toContain('private-test-value');
    }
  });
});
