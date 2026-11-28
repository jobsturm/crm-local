import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  createReadStream,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

const [v1DirArg, v2DirArg] = process.argv.slice(2);
if (!v1DirArg || !v2DirArg) {
  console.error('Usage: node scripts/test-windows-updater.mjs <v1Dir> <v2Dir>');
  process.exit(1);
}

const v1Dir = resolve(v1DirArg);
const v2Dir = resolve(v2DirArg);
const INSTALL_DIR = 'C:\\crm-e2e-test';
const FEED_PORT = 18923;

function sha512Base64(filePath) {
  const hash = createHash('sha512');
  hash.update(readFileSync(filePath));
  return hash.digest('base64');
}

function assertArtifacts(dir, version) {
  const nsisExe = join(dir, `Simpel-CRM-${version}-win-x64.exe`);
  const portableExe = join(dir, `Simpel-CRM-${version}-win-x64-portable.exe`);
  const blockmap = join(dir, `Simpel-CRM-${version}-win-x64.exe.blockmap`);
  const latestYml = join(dir, 'latest.yml');

  for (const file of [nsisExe, portableExe, blockmap, latestYml]) {
    if (!existsSync(file)) {
      throw new Error(`Missing expected release artifact: ${file}`);
    }
  }

  const ymlContent = readFileSync(latestYml, 'utf-8');
  const shaMatch = ymlContent.match(/sha512:\s*([^\r\n]+)/);
  if (!shaMatch?.[1]) {
    throw new Error(`Could not parse sha512 from ${latestYml}:\n${ymlContent}`);
  }
  const ymlSha512 = shaMatch[1].trim();
  const nsisSha512 = sha512Base64(nsisExe);
  const portableSha512 = sha512Base64(portableExe);

  if (ymlSha512 !== nsisSha512) {
    throw new Error(
      `latest.yml SHA-512 mismatch for ${version}: latest.yml=${ymlSha512}, NSIS=${nsisSha512}`
    );
  }
  if (portableSha512 === nsisSha512) {
    throw new Error(`Portable and NSIS executables have identical hashes for ${version}`);
  }

  console.log(`✅ Artifacts & SHA-512 verified for v${version}`);
  return { nsisExe, portableExe, latestYml };
}

function getExeVersion(exePath) {
  if (!existsSync(exePath)) return null;
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Item '${exePath}').VersionInfo.ProductVersion`],
      { encoding: 'utf-8' }
    );
    return out.trim();
  } catch {
    return null;
  }
}

function findLogFiles() {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const candidates = [
    join(appData, 'simpel-crm', 'logs', 'app.log'),
    join(appData, 'Simpel CRM', 'logs', 'app.log'),
  ];
  return candidates.filter((p) => existsSync(p));
}

function findVaultSnapshots() {
  const vaultDir = join(homedir(), 'Simpel-CRM-Vault');
  if (!existsSync(vaultDir)) return [];
  return readdirSync(vaultDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}T/.test(d) && existsSync(join(vaultDir, d, 'manifest.json')))
    .map((d) => ({
      id: d,
      manifest: JSON.parse(readFileSync(join(vaultDir, d, 'manifest.json'), 'utf-8')),
    }));
}

async function main() {
  const v1 = assertArtifacts(v1Dir, '1.4.0');
  assertArtifacts(v2Dir, '99.0.0');

  // Step 1: Silently install v1 (1.4.0)
  let installDir = INSTALL_DIR;
  mkdirSync(installDir, { recursive: true });
  console.log(`Installing v1.4.0 silently into ${installDir}...`);
  try {
    execFileSync(v1.nsisExe, ['/S', '/currentuser', `/D=${installDir}`], { stdio: 'inherit' });
  } catch (installErr) {
    console.warn(`Silent install with /D=${installDir} failed:`, installErr?.message || installErr);
    try {
      const eventOut = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          "Get-WinEvent -FilterHashtable @{LogName='Application'; Level=2} -MaxEvents 5 | Select-Object TimeCreated, ProviderName, Message | Format-List | Out-String",
        ],
        { encoding: 'utf-8' }
      );
      console.warn('Recent Application Error events:\n', eventOut);
    } catch {
      // Ignore if event log query fails
    }

    console.log('Retrying silent install with default directory (/S /currentuser)...');
    execFileSync(v1.nsisExe, ['/S', '/currentuser'], { stdio: 'inherit' });
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const candidates = [
      join(localAppData, 'Programs', 'Simpel CRM'),
      join(localAppData, 'Programs', 'simpel-crm'),
      'C:\\Program Files\\Simpel CRM',
    ];
    const foundDir = candidates.find((dir) => existsSync(join(dir, 'Simpel CRM.exe')));
    if (!foundDir) {
      throw new Error(`Could not locate Simpel CRM.exe after default /S install. Checked: ${candidates.join(', ')}`);
    }
    installDir = foundDir;
  }

  const installedExe = join(installDir, 'Simpel CRM.exe');
  const appUpdateYml = join(installDir, 'resources', 'app-update.yml');

  for (let i = 0; i < 30; i++) {
    if (existsSync(installedExe) && existsSync(appUpdateYml)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (!existsSync(installedExe) || !existsSync(appUpdateYml)) {
    throw new Error(`v1.4.0 installation files not found in ${installDir}`);
  }

  const initialVer = getExeVersion(installedExe);
  console.log(`Installed ProductVersion: ${initialVer}`);
  if (!initialVer?.startsWith('1.4.0')) {
    throw new Error(`Expected installed version 1.4.0, got ${initialVer}`);
  }

  // Step 2: Point app-update.yml to local mock feed with publisherName (exercises signature override)
  writeFileSync(
    appUpdateYml,
    [
      'provider: generic',
      `url: http://127.0.0.1:${FEED_PORT}`,
      'publisherName:',
      '  - Simpel CRM Test Publisher',
      'updaterCacheDirName: simpel-crm-updater',
      '',
    ].join('\n'),
    'utf-8'
  );

  // Step 3: Serve v2Dir over local HTTP with HEAD + Range support
  const requestedPaths = [];
  const server = createServer((req, res) => {
    const reqUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const cleanRel = reqUrl.replace(/^\/+/, '');
    requestedPaths.push(`${req.method} ${reqUrl}`);
    const filePath = join(v2Dir, cleanRel);

    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const totalSize = statSync(filePath).size;
    const rangeHeader = req.headers.range;

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Length': totalSize,
        'Accept-Ranges': 'bytes',
      });
      res.end();
      return;
    }

    if (rangeHeader) {
      const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
      if (match) {
        const start = parseInt(match[1], 10);
        const end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
        });
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.writeHead(200, {
      'Content-Length': totalSize,
      'Accept-Ranges': 'bytes',
    });
    createReadStream(filePath).pipe(res);
  });

  await new Promise((resolveListen) => server.listen(FEED_PORT, '127.0.0.1', resolveListen));
  console.log(`Local update feed listening on http://127.0.0.1:${FEED_PORT}`);

  try {
    // Step 4: Launch installed v1.4.0 with CRM_UPDATER_E2E_AUTO=1
    console.log('Launching installed Simpel CRM.exe (v1.4.0) with CRM_UPDATER_E2E_AUTO=1...');
    const appProc = spawn(installedExe, [], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        CRM_UPDATER_E2E_AUTO: '1',
      },
    });
    appProc.unref();

    // Poll up to 180s for silent NSIS upgrade to 99.0.0
    let upgraded = false;
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const ver = getExeVersion(installedExe);
      if (ver && ver.startsWith('99.0.0')) {
        upgraded = true;
        console.log(`✅ Live auto-update succeeded! Installed ProductVersion is now: ${ver}`);
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }

    console.log('Feed requests observed:', [...new Set(requestedPaths)]);

    const logs = findLogFiles();
    for (const logPath of logs) {
      console.log(`--- Log (${logPath}) ---`);
      console.log(readFileSync(logPath, 'utf-8'));
    }

    const snapshots = findVaultSnapshots();
    console.log(
      `Vault snapshots found (${snapshots.length}):`,
      snapshots.map((s) => `${s.id} [${s.manifest.reason}]`)
    );

    if (!upgraded) {
      const finalVer = getExeVersion(installedExe);
      throw new Error(`Timed out waiting for upgrade to 99.0.0 (current version: ${finalVer})`);
    }

    if (!requestedPaths.some((p) => p.includes('/latest.yml'))) {
      throw new Error('Expected autoUpdater to fetch /latest.yml from local feed');
    }
    if (!requestedPaths.some((p) => p.includes('Simpel-CRM-99.0.0-win-x64.exe'))) {
      throw new Error('Expected autoUpdater to download Simpel-CRM-99.0.0-win-x64.exe');
    }

    const hasPreUpdateSnapshot = snapshots.some((s) => s.manifest.reason === 'pre-update');
    if (!hasPreUpdateSnapshot) {
      throw new Error('Expected pre-update safety snapshot in ~/Simpel-CRM-Vault');
    }

    console.log('🎉 All Windows E2E auto-updater & Data Vault checks passed!');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error('❌ Windows E2E test failed:', err);
  process.exit(1);
});
