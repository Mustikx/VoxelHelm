import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function checkDockerAvailability() {
  try {
    const { stdout } = await execute('docker', ['--version'], { timeout: 5000, windowsHide: true });
    return { available: true, version: stdout.trim() };
  } catch {
    return { available: false, version: null };
  }
}

export function buildDockerComposeYaml({
  serviceName = 'minecraft',
  distribution = 'PAPER',
  minecraftVersion = '1.21.4',
  memoryMb = 2048,
  port = 25565,
  eulaAccepted = false,
} = {}) {
  const safePort = Math.max(1024, Math.min(65535, Number(port) || 25565));
  const safeMem = Math.max(512, Math.min(65536, Number(memoryMb) || 2048));
  const safeName = String(serviceName || 'minecraft').replace(/[^a-zA-Z0-9_-]/g, '-');
  const safeType = String(distribution || 'PAPER').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const safeVer = String(minecraftVersion || '1.21.4').replace(/[^A-Za-z0-9._-]/g, '');

  return [
    'services:',
    `  ${safeName}:`,
    '    image: itzg/minecraft-server:latest',
    '    tty: true',
    '    stdin_open: true',
    '    ports:',
    `      - "${safePort}:25565"`,
    '    environment:',
    `      EULA: "${eulaAccepted === true ? 'TRUE' : 'FALSE'}"`,
    `      TYPE: "${safeType}"`,
    `      VERSION: "${safeVer}"`,
    `      MEMORY: "${safeMem}M"`,
    '    volumes:',
    '      - ./:/data',
    '    restart: unless-stopped',
    '',
  ].join('\n');
}

export async function writeDockerCompose(serverDir, options = {}) {
  if (!serverDir || !path.isAbsolute(serverDir)) throw Error('Select a server folder first');
  const yamlText = buildDockerComposeYaml(options);
  const outPath = path.join(serverDir, 'docker-compose.yml');
  await fs.writeFile(outPath, yamlText, 'utf8');
  return { path: outPath, content: yamlText };
}
