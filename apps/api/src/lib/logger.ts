import pino, { type DestinationStream, type Logger } from 'pino';

/** Redaction paths from docs/design/phase-1-lld.md section 8. Bodies are never logged at all. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.password',
  'req.body.refreshToken',
  'req.body.code',
  'res.body.accessToken',
  'res.body.refreshToken',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.password',
  '*.code',
];

export function createLogger(level: string, stream?: DestinationStream): Logger {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, stream);
}
