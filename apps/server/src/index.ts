import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
for (const candidate of [
  path.resolve(process.cwd(), '.env'),
  path.resolve(currentDir, '../../../.env'),
]) {
  if (fs.existsSync(candidate)) {
    process.loadEnvFile(candidate);
  }
}

const config = loadConfig();
const { fastify } = await buildApp(config);

async function closeGracefully(signal: string): Promise<void> {
  fastify.log.info({ signal }, 'Остановка сервера...');
  await fastify.close();
  process.exit(0);
}

process.on('SIGINT', () => void closeGracefully('SIGINT'));
process.on('SIGTERM', () => void closeGracefully('SIGTERM'));

try {
  await fastify.listen({ host: config.host, port: config.port });
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
