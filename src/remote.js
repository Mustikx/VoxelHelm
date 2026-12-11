import { stripControlChars } from './doctor.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';

async function sshFile(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n"$%]/.test(value)) throw Error('Enter an absolute SSH file path');
  if (process.platform !== 'win32' && value.includes('\\')) throw Error('Enter an absolute SSH file path');
  if (!(await fs.lstat(value)).isFile()) throw Error('SSH settings require a regular file');
  return process.platform === 'win32' ? value.replaceAll('\\','/') : value;
}

async function connection({ host, user, port, knownHostsFile, identityFile }) {
  if (typeof host !== 'string' || (!isIP(host) && !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i.test(host)) ||
      host.length > 253) throw Error('Enter an SSH hostname or IP address');
  if (typeof user !== 'string' || !/^[a-z_][a-z\d_.-]{0,63}$/i.test(user)) throw Error('Enter a valid SSH username');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Enter an SSH port from 1 to 65535');
  const flags = ['-F','none','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oCheckHostIP=no',
    '-oUpdateHostKeys=no','-oForwardAgent=no','-oClearAllForwardings=yes','-oPreferredAuthentications=publickey',
    '-oConnectTimeout=10','-oServerAliveInterval=10','-oServerAliveCountMax=2','-oPort='+port];
  if (knownHostsFile) flags.push('-oGlobalKnownHostsFile=none','-oUserKnownHostsFile="'+await sshFile(knownHostsFile)+'"');
  if (identityFile) flags.push('-oIdentitiesOnly=yes','-i',await sshFile(identityFile));
  return { host, user, target: user+'@'+(isIP(host) === 6 ? '['+host+']' : host), flags };
}

export async function validateRemoteServiceTarget(data) {
  if (!data || typeof data !== 'object' || !data.knownHostsFile || !data.identityFile) throw Error('Explicit SSH host keys and identity are required');
  await connection(data);
  if (typeof data.service !== 'string' || !/^[a-z0-9][a-z0-9_.@-]{0,100}\.service$/i.test(data.service)) throw Error('Enter a systemd .service unit name');
}

function remotePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !/^\/[a-z\d ._/-]*$/i.test(value) ||
      value.split('/').some(part => part === '..' || part === '.')) throw Error('Enter an absolute SFTP path using letters, numbers, spaces, dots, underscores or hyphens');
  return value;
}

function runOpenSSH(program, args, { input = '', cwd, timeout = 30_000 } = {}) {
  if (process.platform === 'win32') {
    program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', program+'.exe');
  }
  return new Promise((resolve, reject) => {
    const process = execFile(program, args, { cwd, timeout, maxBuffer: 256 * 1024, windowsHide:true }, (error, stdout, stderr) => {
      if (error?.code === 'ENOENT') return reject(Error('Install OpenSSH Client to use remote management'));
      if (error?.killed) return reject(Error('The OpenSSH operation exceeded its time or output limit'));
      if (error) return reject(Error(stripControlChars(stderr).trim() || 'OpenSSH operation failed'));
      resolve(stripControlChars(stdout).trim());
    });
    process.stdin.on('error', () => {});
    process.stdin.end(input);
  });
}

export async function remoteOperation(action, data, execute = runOpenSSH) {
  const { host, user, flags, target } = await connection(data);
  const sftp = (input, options) => execute('sftp',['-b','-',...flags,target],{ input, ...options });
  if (action === 'remote-list') return { output:await sftp('@ls -la "'+remotePath(data.remotePath)+'"\n') };
  if (action === 'remote-service') {
    if (typeof data.service !== 'string' || !/^[a-z0-9][a-z0-9_.@-]{0,100}\.service$/i.test(data.service)) {
      throw Error('Enter a systemd .service unit name');
    }
    if (!['status','start','stop','restart'].includes(data.operation)) throw Error('Unsupported service operation');
    if (data.operation !== 'status' && data.confirmed !== true) throw Error('Confirm the operation on the remote host');
    const operation = data.operation === 'status'
      ? ['show','--property=LoadState,ActiveState,SubState'] : [data.operation];
    return { output:await execute('ssh',['-T',...flags,'-l',user,host,'systemctl','--no-pager','--no-ask-password',...operation,'--',data.service]) };
  }
  if (action !== 'remote-download' && action !== 'remote-upload') throw Error('Unknown remote action');
  if (data.confirmed !== true) throw Error('Confirm the file transfer');
  if (typeof data.localPath !== 'string' || !path.isAbsolute(data.localPath)) throw Error('Enter an absolute local file path');
  const remote = remotePath(data.remotePath);
  const local = path.resolve(data.localPath);
  if (action === 'remote-download') {
    const parent = await fs.realpath(path.dirname(local));
    const destination = path.join(parent, path.basename(local));
    try {
      await fs.lstat(destination);
      throw Error('The local destination already exists');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const stage = await fs.mkdtemp(path.join(parent,'.vh-download-'));
    const payload = path.join(stage,'payload');
    try {
      await sftp('@get "'+remote+'" payload\n',{ cwd:stage, timeout:180_000 });
      if (!(await fs.lstat(payload)).isFile()) throw Error('Expected a regular downloaded file');
      await fs.link(payload,destination);
      return { path:destination };
    } finally {
      await fs.unlink(payload).catch(() => {});
      await fs.rmdir(stage).catch(() => {});
    }
  }
  if (!(await fs.lstat(local)).isFile()) throw Error('Choose a regular local file');
  const name = path.basename(local);
  if (!/^[a-z\d][a-z\d ._-]{0,180}$/i.test(name)) throw Error('The local filename contains unsupported characters');
  const stage = await fs.mkdtemp(path.join(os.tmpdir(),'vh-upload-'));
  const payload = path.join(stage,'payload');
  const folder = remote.replace(/\/+$/,'')+'/vh-upload-'+randomUUID();
  try {
    await fs.copyFile(local,payload,fs.constants.COPYFILE_EXCL);
    await sftp('@mkdir "'+folder+'"\n@put payload "'+folder+'/.incomplete"\n@rename "'+folder+'/.incomplete" "'+folder+'/'+name+'"\n',
      { cwd:stage, timeout:180_000 });
    return { path:folder+'/'+name };
  } finally {
    await fs.unlink(payload).catch(() => {});
    await fs.rmdir(stage).catch(() => {});
  }
}
