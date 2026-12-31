'use strict';
// For the demos that start the real app with phone access: a script loaded before it, so that it never finds this
// computer's own NetBird or networks, and never reaches a push service.

/** `netbird`: a file with what `netbird status --json` says. Not there: NetBird isn't installed. `push`: a stand-in service's address.
 *  `keyring`: keys are kept without the computer's own, which a Linux in CI doesn't have. */
const standIns = ({ netbird, push = null, keyring = false }) => `{
  const fs = require('node:fs');
  const os = require('node:os');
  const https = require('node:https');
  const child = require('node:child_process');
  const isNetBird = (file) => /(^|\\/)netbird$/i.test(String(file)) && String(file) !== ${JSON.stringify(netbird)};
  const { existsSync } = fs;
  const { execFile } = child;
  fs.existsSync = (file) => existsSync(isNetBird(file) ? ${JSON.stringify(netbird)} : file);
  child.execFile = (file, ...rest) => {
    if (!isNetBird(file)) return execFile(file, ...rest);
    const done = rest.at(-1);
    fs.readFile(${JSON.stringify(netbird)}, 'utf8', done);
  };
  const own = { family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' };
  os.networkInterfaces = () => ({ lo0: [own], utun9: [own] });
  if (${JSON.stringify(keyring)}) Object.assign(require('electron').safeStorage, {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (text) => Buffer.from('stand-in:' + Buffer.from(text).toString('base64')),
    decryptString: (bytes) => Buffer.from(Buffer.from(bytes).toString().slice('stand-in:'.length), 'base64').toString()
  });
  const { request } = https;
  https.request = (options, ...rest) => {
    const host = options?.hostname ?? options?.host;
    if (!/(^|\\.)(push\\.apple\\.com|googleapis\\.com|push\\.services\\.mozilla\\.com)$/.test(String(host))) return request(options, ...rest);
    if (!${JSON.stringify(push)}) throw new Error('no push service here');
    const to = new URL(${JSON.stringify(push)});
    return request({ ...options, host: to.hostname, hostname: to.hostname, port: to.port, rejectUnauthorized: false }, ...rest);
  };
}`;

module.exports = { standIns };
