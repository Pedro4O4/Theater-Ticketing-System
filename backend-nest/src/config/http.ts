import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

const readMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

const imageRoutes = [
  ['POST', /^\/api\/v1\/(?:event|theater|user\/create)\/?$/],
  ['PUT', /^\/api\/v1\/(?:event\/[\da-f]{24}|theater\/[\da-f]{24}|user\/profile)\/?$/i],
  ['POST', /^\/api\/v1\/booking\/[\da-f]{24}\/receipt\/?$/i],
] as const;

export function configureHttp(app: INestApplication) {
  const origins = new Set(app.get(ConfigService).getOrThrow<string>('CORS_ORIGINS').split(','));
  const logger = new Logger('Http');

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const started = Date.now();
    res.once('finish', () => logger.log({
      method: req.method,
      status: res.statusCode,
      durationMs: Date.now() - started,
    }));
    next();
  });
  app.enableCors({
    origin: (origin: string | undefined, callback: (error: Error | null, allowed: boolean) => void) =>
      callback(null, !!origin && origins.has(origin)),
    credentials: true,
  });
  app.use(cookieParser());
  app.use('/api/v1', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const origin = req.get('Origin');
    if (!readMethods.has(req.method) && (!origin || !origins.has(origin))) {
      res.status(403).json({ statusCode: 403, message: 'Request origin is not allowed' });
      return;
    }
    next();
  });

  const defaultJson = json({ limit: '1mb', inflate: false });
  const imageJson = json({ limit: '5mb', inflate: false });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const acceptsImage = imageRoutes.some(([method, path]) => method === req.method && path.test(req.path));
    (acceptsImage ? imageJson : defaultJson)(req, res, next);
  });
  app.use(urlencoded({ extended: false, limit: '1mb', inflate: false }));
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    validationError: { target: false, value: false },
  }));
}
