import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Application, Request, Response } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import config from './configs/config.js';
import errorMiddleware from './middlewares/error.js';
import routes from './routes/index.js';
import { resolveUploadStorageRoot } from './utilities/uploadValidation.js';

const app: Application = express();

// ───── GLOBAL MIDDLEWARE ──────────────────────────────

// Mounted before helmet, so the header helmet sets everywhere else is set here by hand.
app.use('/api/images', (_req: Request, res: Response, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/api/images', express.static(resolveUploadStorageRoot()));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
const prodCSPDirectives: Record<string, string[]> = {
  'script-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
  'img-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
};

const devCSPDirectives: Record<string, string[]> = {
  'script-src': ["'self'", "'unsafe-eval'", "'unsafe-inline'", 'http://localhost:3000'],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
  'img-src': ["'self'", 'http://localhost:3000'],
  'style-src': ["'self'", "'unsafe-inline'", 'http://localhost:3000'],
  'font-src': ["'self'"],
  'connect-src': ["'self'", 'http://localhost:3000', 'ws://localhost:3000'],
};

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: config.node_env === 'development' ? devCSPDirectives : prodCSPDirectives,
    },
  }),
);
app.use(morgan('dev'));
app.use(cookieParser());

// ───── CORS ──────────────────────────────

const allowedOrigins =
  config.node_env === 'development'
    ? ['http://localhost:3000', config.client_url_dev]
    : [config.client_url_prod];

app.use(
  cors({
    origin: function (origin, callback) {
      if (config.node_env === 'development') {
        callback(null, true);
      } else if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        console.warn('Block by CORS:', origin);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'X-Fingerprint',
      'csrf-token',
      'CSRF-Token',
      'Origin',
      'Accept',
      'Idempotency-Key',
    ],
    exposedHeaders: ['X-CSRF-Token'],
  }),
);

// ───── ROUTES ──────────────────────────────

app.get('/', (_req: Request, res: Response) => {
  res.send('Hello World!');
});

app.use('/api', routes);

// ───── ERROR HANDLING ──────────────────────────────

app.use(errorMiddleware);

app.use((_req: Request, res: Response) => {
  res.status(404).json('YOU HAVE GOT LOST !');
});

export default app;
