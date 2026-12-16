import * as Sentry from '@sentry/node';
import { env } from './env';

let initialized = false;

/** Initialise Sentry/owlee error tracking when a DSN is configured. */
export function initSentry(): void {
  if (initialized) return;
  const dsn = (process.env.OWLEE_DSN || process.env.SENTRY_DSN || '').trim();
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.OWLEE_ENVIRONMENT || env.nodeEnv || 'production',
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    },
  });
  initialized = true;
}
