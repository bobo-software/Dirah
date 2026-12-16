import { inspect } from 'node:util';
import { SeverityNumber, logs } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';
import { env } from './env';

type ConsoleMethod = 'debug' | 'log' | 'info' | 'warn' | 'error';

const MAX_LOG_BODY = 16_000;

function formatArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  return inspect(value, { depth: 4, breakLength: 120, maxArrayLength: 50, maxStringLength: 4000 });
}

function formatLogBody(args: unknown[]): string {
  const text = args.map(formatArg).join(' ');
  return text.length > MAX_LOG_BODY ? `${text.slice(0, MAX_LOG_BODY)}…` : text;
}

function installConsoleLogging(): void {
  const logger = logs.getLogger('dirah-console');
  const levels: Record<ConsoleMethod, { severityNumber: SeverityNumber; severityText: string }> = {
    debug: { severityNumber: SeverityNumber.DEBUG, severityText: 'DEBUG' },
    log: { severityNumber: SeverityNumber.INFO, severityText: 'INFO' },
    info: { severityNumber: SeverityNumber.INFO, severityText: 'INFO' },
    warn: { severityNumber: SeverityNumber.WARN, severityText: 'WARN' },
    error: { severityNumber: SeverityNumber.ERROR, severityText: 'ERROR' },
  };

  for (const method of Object.keys(levels) as ConsoleMethod[]) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      try {
        const error = args.find((arg): arg is Error => arg instanceof Error);
        logger.emit({
          severityNumber: levels[method].severityNumber,
          severityText: levels[method].severityText,
          body: formatLogBody(args),
          attributes: { 'log.source': 'console', 'log.method': method },
          ...(error ? { exception: error } : {}),
        });
      } catch {
        // Never let telemetry break application logging.
      }
    };
  }
}

let started = false;
let shutdownSdk: (() => Promise<void>) | null = null;

export function startTelemetry(): void {
  if (started) return;
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;

  const token = (process.env.OWLEE_OTLP_TOKEN ?? '').trim();
  const endpoint = (process.env.OWLEE_OTLP_ENDPOINT ?? 'https://owlee.bobosoftware.co.za/otlp')
    .trim()
    .replace(/\/$/, '');
  if (!token || !endpoint) return;

  const serviceName = (process.env.OWLEE_SERVICE_NAME ?? 'dirah-api').trim() || 'dirah-api';
  const environment = (process.env.OWLEE_ENVIRONMENT ?? env.nodeEnv ?? 'production').trim() || 'production';
  const headers = { Authorization: `Bearer ${token}` };
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
  });

  const sdk = new NodeSDK({
    resource,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces`, headers }),
    logRecordProcessors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({ url: `${endpoint}/v1/logs`, headers }),
        scheduledDelayMillis: 2000,
      }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => {
          const url = request.url ?? '';
          return url === '/health' || url === '/health/ready';
        },
        ignoreOutgoingRequestHook: (request) => {
          const host = String(request.hostname ?? request.host ?? '');
          return host === 'owlee.bobosoftware.co.za';
        },
      }),
      new ExpressInstrumentation(),
      new PgInstrumentation(),
    ],
  });

  try {
    sdk.start();
    started = true;
    shutdownSdk = () => sdk.shutdown();
    installConsoleLogging();

    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        void sdk.shutdown().catch(() => undefined).finally(() => process.exit(0));
      });
    }
  } catch (error) {
    console.error('Failed to start OpenTelemetry', error);
  }
}

export async function shutdownTelemetry(): Promise<void> {
  if (shutdownSdk) {
    const shutdown = shutdownSdk;
    shutdownSdk = null;
    await shutdown();
  }
}

startTelemetry();
