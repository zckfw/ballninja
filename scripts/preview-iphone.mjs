import { spawn, spawnSync } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Compila frontend/dist antes de iniciar wrangler dev + Cloudflare Quick Tunnel na mesma origem,
// evitando manifesto de assets obsoleto e permitindo medir a versão compilada em HTTPS real.
const PORT = Number(process.env.BALLNINJA_PREVIEW_PORT ?? '8787');
const isWin = process.platform === 'win32';
const cwd = process.cwd();

function resolveCloudflared() {
  const candidates = isWin
    ? [
        'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
        'C:\\Program Files\\cloudflared\\cloudflared.exe',
      ]
    : ['/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return 'cloudflared';
}

console.log('1/3 Compilando frontend/dist (npm run build:web)...');
const viteBin = resolve(cwd, 'node_modules', 'vite', 'bin', 'vite.js');
const build = spawnSync(process.execPath, [viteBin, 'build', '--config', 'frontend/vite.config.ts'], {
  stdio: 'inherit',
  cwd,
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const wranglerBin = resolve(cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const cloudflaredBin = resolveCloudflared();
const children = [];
let shuttingDown = false;
let wranglerReady = false;
let tunnelUrl = null;
let dnsReady = false;

function printBannerIfReady() {
  if (!wranglerReady || !tunnelUrl || !dnsReady) return;
  console.log('\n============================================================');
  console.log(`  Preview compilado HTTPS pronto: ${tunnelUrl}`);
  console.log(`  Local (mesma origem):          http://127.0.0.1:${PORT}`);
  console.log('  Pressione Ctrl+C para encerrar tudo.');
  console.log('============================================================\n');
}

async function waitForCloudflareDns(urlStr) {
  const host = new URL(urlStr).hostname;
  const resolver = new Resolver();
  resolver.setServers(['108.162.193.191', '1.1.1.1']);
  console.log(`[dns] Aguardando publicação de ${host}...`);
  while (!shuttingDown) {
    try {
      const addrs = await resolver.resolve4(host);
      if (addrs.length > 0) {
        dnsReady = true;
        console.log(`[dns] ${host} resolvido (${addrs[0]}).`);
        printBannerIfReady();
        return;
      }
    } catch {
      // Ainda propagando na Cloudflare.
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

function spawnManaged(label, command, args) {
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    env: process.env,
  });
  children.push(child);

  const handleChunk = (chunk, isErr) => {
    const text = chunk.toString('utf8');
    if (label === 'wrangler' && text.includes(`http://127.0.0.1:${PORT}`)) {
      wranglerReady = true;
      printBannerIfReady();
    }
    if (label === 'tunnel') {
      const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match && !tunnelUrl) {
        tunnelUrl = match[0];
        void waitForCloudflareDns(tunnelUrl);
      }
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (label === 'tunnel' && !line.includes('trycloudflare.com') && !line.includes('ERR')) {
        continue;
      }
      (isErr ? process.stderr : process.stdout).write(`[${label}] ${line}\n`);
    }
  };

  child.stdout.on('data', (chunk) => handleChunk(chunk, false));
  child.stderr.on('data', (chunk) => handleChunk(chunk, true));
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[${label}] encerrou com código ${code ?? 'desconhecido'}`);
      shutdown(code ?? 1);
    }
  });
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      if (isWin && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      // Ignora erro ao encerrar processo filho.
    }
  }
  setTimeout(() => process.exit(exitCode), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`2/3 Iniciando Wrangler local (dist + /api) em http://127.0.0.1:${PORT}...`);
spawnManaged('wrangler', process.execPath, [
  wranglerBin,
  'dev',
  '--port',
  String(PORT),
  '--ip',
  '127.0.0.1',
]);

console.log('3/3 Abrindo Cloudflare Quick Tunnel...');
spawnManaged('tunnel', cloudflaredBin, ['tunnel', '--url', `http://127.0.0.1:${PORT}`]);
