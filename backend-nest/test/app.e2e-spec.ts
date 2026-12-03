import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { AppController } from '../src/app.controller';
import { AppService } from '../src/app.service';
import { configureHttp } from '../src/config/http';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

describe('HTTP boundary', () => {
  let app: INestApplication;
  const origin = 'http://localhost:3000';

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])],
      controllers: [AppController],
      providers: [AppService, { provide: APP_GUARD, useClass: ThrottlerGuard }, {
        provide: ConfigService,
        useValue: new ConfigService({ CORS_ORIGINS: origin }),
      }],
    }).compile();

    app = moduleFixture.createNestApplication({ bodyParser: false, logger: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(() => app.close());

  it('serves a minimal liveness response with security headers', async () => {
    await request(app.getHttpServer()).get('/health')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect(200, { status: 'ok' });
  });

  it('does not expose test mail', async () => {
    await request(app.getHttpServer()).get('/test-email').expect(404);
  });

  it('allows CORS only for the configured frontend origin', async () => {
    await request(app.getHttpServer()).get('/health').set('Origin', origin)
      .expect('Access-Control-Allow-Origin', origin);
    const response = await request(app.getHttpServer()).get('/health')
      .set('Origin', 'https://other.example');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects oversized JSON outside image routes', async () => {
    await request(app.getHttpServer()).post('/api/v1/auth/register')
      .set('Origin', origin).send({ data: 'a'.repeat(1024 * 1024) }).expect(413);
  });

  it('rate limits repeated requests to the same route', async () => {
    for (let count = 0; count < 5; count++) {
      await request(app.getHttpServer()).get('/').expect(200);
    }
    await request(app.getHttpServer()).get('/').expect(429);
  });
});
