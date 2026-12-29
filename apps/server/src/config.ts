import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultWebDistDir = path.resolve(currentDir, '../../web/dist');

export type ServerConfig = {
  host: string;
  port: number;
  sqlitePath: string;
  corsOrigin: string | undefined;
  maxParticipantsDefault: number;
  webDistDir: string;
  trustProxy: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT ?? 3000);
  const maxParticipantsDefault = Number(env.MAX_PARTICIPANTS_DEFAULT ?? 2);
  const trustProxyRaw = env.TRUST_PROXY?.trim().toLowerCase();

  return {
    host: env.HOST?.trim() || '0.0.0.0',
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    sqlitePath: env.SQLITE_PATH?.trim() || './data/watch-together.sqlite',
    corsOrigin: env.CORS_ORIGIN?.trim() || undefined,
    maxParticipantsDefault:
      Number.isInteger(maxParticipantsDefault) &&
      maxParticipantsDefault >= 2 &&
      maxParticipantsDefault <= 10
        ? maxParticipantsDefault
        : 2,
    webDistDir: env.WEB_DIST_DIR?.trim() || defaultWebDistDir,
    trustProxy: trustProxyRaw === 'true' || trustProxyRaw === '1',
  };
}
