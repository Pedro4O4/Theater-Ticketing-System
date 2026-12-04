import { pathToFileURL } from 'node:url';

const scm = 'https://backend-nest-a8dffcc9cgd9g5bf.scm.westeurope-01.azurewebsites.net';
const backend = 'https://backend-nest-a8dffcc9cgd9g5bf.westeurope-01.azurewebsites.net';
const frontend = 'https://purple-wave-002c50103.2.azurestaticapps.net';
const knownSettings = new Set([
  'NODE_ENV', 'PORT', 'MONGODB_URI', 'JWT_SECRET', 'JWT_EXPIRES_IN',
  'CORS_ORIGINS', 'EMAIL_USER', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI', 'GOOGLE_REFRESH_TOKEN', 'mail',
]);

// Only known classifications leave the process. Never emit raw logs or settings.
export function summarizeStartupLog(log) {
  const invalidSettings = new Set();
  for (const match of log.matchAll(/\b([A-Z_]+|mail) \(([a-z.]+)\)/g)) {
    if (knownSettings.has(match[1])) invalidSettings.add(`${match[1]} (${match[2]})`);
  }
  return {
    invalidSettings: [...invalidSettings].sort(),
    missingProductionMail: log.includes('Production requires Gmail OAuth configuration'),
    missingModule: /Cannot find module|ERR_MODULE_NOT_FOUND/.test(log),
    missingEntryPoint: /Cannot find module ['"][^'"\r\n]*\/dist\/main(?:\.js)?['"]/.test(log),
    mongoConnectionFailure: /MongooseServerSelectionError|MongoServerSelectionError|Unable to connect to the database/.test(log),
    syntaxError: /SyntaxError:/.test(log),
    applicationStarted: log.includes('Nest application successfully started'),
    startupProbeFailure: /didn't respond to HTTP pings|failed to start|failed during startup/i.test(log),
  };
}

function attribute(tag, name) {
  const value = tag.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`));
  return (value?.[1] ?? value?.[2] ?? '')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

async function main() {
  const profile = process.env.AZURE_PUBLISH_PROFILE ?? '';
  delete process.env.AZURE_PUBLISH_PROFILE;
  const tags = profile.match(/<publishProfile\s[^>]+>/g) ?? [];
  const tag = tags.find((value) => ['MSDeploy', 'ZipDeploy'].includes(attribute(value, 'publishMethod')));
  if (!tag) throw new Error('Deployment profile unavailable');
  const username = attribute(tag, 'userName');
  const password = attribute(tag, 'userPWD');
  if (!username || !password) throw new Error('Deployment authentication unavailable');
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

  async function getScm(path, headers = {}) {
    const url = new URL(path, scm);
    if (url.origin !== scm || !url.pathname.startsWith('/api/vfs/')) {
      throw new Error('Unsupported diagnostics path');
    }
    const response = await fetch(url, {
      headers: { Authorization: auth, ...headers },
      redirect: 'error', signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw new Error(`Diagnostics HTTP ${response.status}`);
    return response;
  }

  const entries = await (await getScm('/api/vfs/LogFiles/')).json();
  const files = entries.filter((entry) =>
    /^[\w.-]*docker\.log$/.test(entry.name) && !entry.name.includes('_scm_'))
    .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)))
    .slice(0, 3);
  console.log(JSON.stringify({ diagnosticLogCount: files.length }));
  for (const file of files) {
    const response = await getScm(`/api/vfs/LogFiles/${encodeURIComponent(file.name)}`, { Range: 'bytes=-262144' });
    const log = await response.text();
    console.log(JSON.stringify({ logDate: file.name.match(/^\d{4}_\d{2}_\d{2}/)?.[0], ...summarizeStartupLog(log) }));
  }
  await Promise.all([
    { url: `${backend}/health`, method: 'GET', headers: {} },
    { url: `${backend}/api/v1/auth/login`, method: 'OPTIONS', headers: {
      Origin: frontend, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
    } },
  ].map(async ({ url, method, headers }) => {
    try {
      const response = await fetch(url, { method, headers, signal: AbortSignal.timeout(35000) });
      console.log(JSON.stringify({ probe: method, status: response.status,
        frontendOriginAllowed: response.headers.get('access-control-allow-origin') === frontend }));
      await response.body?.cancel();
    } catch { console.log(JSON.stringify({ probe: method, failed: true })); }
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Transport errors can contain credentials. Emit only our fixed categories.
    const knownError = /^(Deployment (?:profile|authentication) unavailable|Diagnostics HTTP \d{3}|Unsupported diagnostics path)$/;
    console.error(knownError.test(error.message) ? error.message : 'Startup diagnostics could not be completed');
    process.exitCode = 1;
  });
}
