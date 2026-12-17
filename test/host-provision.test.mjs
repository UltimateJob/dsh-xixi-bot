import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const script = readFileSync(new URL('../scripts/provision-ubuntu.sh', import.meta.url), 'utf8')
const header = Buffer.from('0000000b7373682d6564323535313900000020', 'hex')
const publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x
const key = 'ssh-ed25519 ' + Buffer.concat([header, Buffer.from(publicKey, 'base64url')]).toString('base64')
const skip = process.platform === 'win32'

// Exercise the same stdin entry point as SSH. Stub out privileged operations,
// network/package calls and /run before starting a shell, even if CI is root.
function provision({ name = 'dsh-xixi', pub = key, overrides = '', login = 'root' } = {}) {
  const helpers = `
id() { if [ "$#" -eq 2 ]; then echo 1000; else echo 0; fi; }
flock() { return 0; }
apt() { exit 99; }
browser_ready() { return 0; }
chrome_install() { exit 99; }
account() { echo "account $1"; }
dpkg-query() { echo installed; }
${overrides}
`
  // POSIX functions can't have a hyphen on dash.
  const input = script.replace('exec 9>/run/dsh-xixi-provision.lock', ':')
    .replace('grep -Eq \'^ID="?ubuntu"?$\' /etc/os-release', ':')
    .replace('main "$@" </dev/null', helpers + '\nmain "$@" </dev/null')
    .replaceAll('dpkg-query', 'package_status')
  assert.ok(!input.includes('>/run/'))
  assert.ok(input.includes('apt() { exit 99; }'))
  return spawnSync('/bin/sh', ['-s', '--', pub, name], {
    input, encoding: 'utf8', env: { SUDO_USER: login, SUDO_UID: '1000' },
  })
}

test('the provisioning script accepts an Ed25519 key only for its intended non-root account', { skip }, () => {
  assert.equal(spawnSync('/bin/sh', ['-n'], { input: script }).status, 0)
  for (const pub of ['no key', 'ssh-rsa fake', key + '\n' + key, 'ssh-ed25519 ' + 'A'.repeat(68)]) {
    assert.equal(provision({ pub }).status, 2)
  }
  for (const name of ['root', '../other', 'dsh-xixi\nroot', 'bot;echo']) {
    assert.equal(provision({ name }).status, 2)
  }
  assert.equal(provision({ name: 'existing' }).status, 3)
  assert.equal(provision({ name: 'other', login: 'owner' }).status, 3)
  assert.equal(provision({ name: 'owner', login: 'owner' }).status, 0)
})

test('an already configured server skips package installs and reports each phase', { skip }, () => {
  const result = provision({ pub: key + ' dsh-xixi-bot' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'account check', 'XIXI_STAGE:packages', 'XIXI_STAGE:browser', 'XIXI_STAGE:key', 'account grant',
  ])
})

test('an unavailable browser, apt failures or a busy lock never grant SSH access', { skip }, () => {
  for (const [overrides, code] of [
    ['flock() { return 1; }', 8],
    ['account() { return 3; }', 3],
    ['browser_ready() { return 1; }; dpkg() { echo arm64; }', 4],
    ['package_status() { return 1; }; apt() { return 1; }', 5],
    ['browser_ready() { return 1; }; dpkg() { echo amd64; }; chrome_install() { return 1; }', 6],
  ]) {
    const result = provision({ overrides })
    assert.equal(result.status, code, result.stderr)
    assert.doesNotMatch(result.stdout, /account grant/)
  }
})

// Run the embedded key writer against real temporary files. Only the
// account registry, home root and privilege transition are simulated.
test('authorized_keys preserves unrelated lines, rejects unsafe paths and recognizes legacy accounts', { skip }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'xixi-keys-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const embedded = script.split("<<'PY'\n")[1].split('\nPY\n')[0]
  const helper = embedded.split('\ntry:\n    configure()')[0]
  const tests = String.raw`
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import tempfile

def rejected(func):
    try:
        func()
    except (SystemExit, OSError):
        return
    raise AssertionError('unsafe account accepted')

def exercise():
    global phase, dedicated
    root = Path.cwd()
    home_dir = root / user
    home_dir.mkdir(mode=0o700)
    folder = home_dir / '.ssh'
    path = folder / 'authorized_keys'
    target = root / 'outside'
    target.write_bytes(b'unchanged')
    record = SimpleNamespace(pw_name=user, pw_uid=1000, pw_gid=1000,
                            pw_shell='/bin/bash', pw_gecos='', pw_dir=home)
    # Simulate a /home owned by root, everything beneath it by the test uid.
    actual = os.getuid()
    check_file = secure
    def virtual_secure(info, uid, directory=False):
        check_file(info, actual, directory)
    orig_open = os.open
    def virtual_open(name, flags, *args, **kwargs):
        if name == '/home':
            name = str(root)
        return orig_open(name, flags, *args, **kwargs)

    with patch('pwd.getpwnam', return_value=record), patch('pwd.getpwuid', return_value=record), \
         patch('grp.getgrgid', return_value=SimpleNamespace(gr_name=user)), \
         patch('os.getgrouplist', return_value=[1000]), patch('os.setgroups'), \
         patch('os.setgid'), patch('os.setuid'), patch('os.open', virtual_open), \
         patch('__main__.secure', virtual_secure):
        dedicated = True
        # A pre-existing dsh-xixi identity is not by itself permission.
        rejected(configure)
        assert not folder.exists()
        record.pw_gecos = marker
        configure()
        assert not folder.exists()
        phase = 'grant'
        configure()
        assert path.read_bytes() == entry + b'\n'
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        record.pw_gecos = ''
        configure()
        assert path.read_bytes() == entry + b'\n'
        with patch('os.getgrouplist', return_value=[1000, 27]):
            rejected(configure)
        # A sudo user can add its own key, but never loosen existing grants.
        dedicated = False
        path.write_bytes(b'# keep')
        configure()
        configure()
        assert path.read_bytes() == b'# keep\n' + entry + b'\n'
        path.write_bytes(b'command="review" ' + key.encode())
        rejected(configure)
        path.unlink()
        path.symlink_to(target)
        rejected(configure)
        path.unlink()
        os.link(target, path)
        rejected(configure)
        path.unlink()
        folder.rmdir()
        folder.symlink_to(root)
        rejected(configure)
        assert target.read_bytes() == b'unchanged'
        assert not (root / 'authorized_keys').exists()

exercise()
`
  const result = spawnSync('python3', ['-I', '-', 'check', 'dsh-xixi', key], {
    input: helper + tests, encoding: 'utf8', cwd: dir, env: { ...process.env, SUDO_UID: '1000' },
  })
  assert.equal(result.status, 0, result.stderr)
})
