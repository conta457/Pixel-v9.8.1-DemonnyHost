import fs from 'node:fs/promises';
import path from 'node:path';

function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function processIdentity(pid) {
  if (!processExists(pid)) return null;
  if (process.platform !== 'linux') return { startToken: null, cmdline: [], cwd: null };
  try {
    const [rawStat, rawCmdline, cwd] = await Promise.all([
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      fs.readFile(`/proc/${pid}/cmdline`),
      fs.readlink(`/proc/${pid}/cwd`).catch(() => null)
    ]);
    const afterName = rawStat.slice(rawStat.lastIndexOf(')') + 2).trim().split(/\s+/);
    return {
      startToken: afterName[19] || null,
      cmdline: rawCmdline.toString('utf8').split('\0').filter(Boolean),
      cwd
    };
  } catch {
    return { startToken: null, cmdline: [], cwd: null };
  }
}

async function isLockedSakura(pid, lock, rootDir) {
  const identity = await processIdentity(pid);
  if (!identity) return false;
  if (lock?.processStart && identity.startToken && String(lock.processStart) !== String(identity.startToken)) return false;

  const expectedRoot = path.resolve(lock?.rootDir || rootDir);
  const expectedScript = path.join(expectedRoot, 'src', 'index.js');
  const scriptMatches = identity.cmdline.some((part) => {
    const value = String(part || '');
    if (path.isAbsolute(value)) return path.resolve(value) === expectedScript;
    return value === 'src/index.js' && identity.cwd && path.resolve(identity.cwd) === expectedRoot;
  });

  if (scriptMatches) return true;
  // Em plataformas sem /proc, um token salvo e ainda igual é a melhor prova disponível.
  return process.platform !== 'linux' && Boolean(lock?.processStart);
}

export async function acquireSingleInstance(rootDir) {
  const lockFile = path.join(rootDir, 'data', 'sakura.pid');
  await fs.mkdir(path.dirname(lockFile), { recursive: true });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const identity = await processIdentity(process.pid);
      const handle = await fs.open(lockFile, 'wx');
      await handle.writeFile(`${JSON.stringify({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        rootDir: path.resolve(rootDir),
        processStart: identity?.startToken || null
      })}\n`);
      await handle.close();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        try {
          const data = JSON.parse(await fs.readFile(lockFile, 'utf8'));
          if (Number(data?.pid) === process.pid) await fs.rm(lockFile, { force: true });
        } catch {}
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let lock = {};
      try { lock = JSON.parse(await fs.readFile(lockFile, 'utf8')); } catch {}
      const pid = Number(lock?.pid);
      if (await isLockedSakura(pid, lock, rootDir)) {
        const duplicate = new Error(`A Aiko já está rodando no PID ${pid}. Não abra uma segunda instância.`);
        duplicate.code = 'SAKURA_ALREADY_RUNNING';
        throw duplicate;
      }
      await fs.rm(lockFile, { force: true });
    }
  }
  throw new Error('Não foi possível criar o bloqueio de instância da Aiko.');
}
