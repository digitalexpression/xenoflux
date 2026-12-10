import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopInstanceRuntime, targetStartSeconds } from '../src/desktop-instance-runtime.js';
import { DESKTOP_APP } from '../src/desktop-runtime.js';

const self = { pid: 10, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:00 2026', executable: '/usr/bin/node' };
const caller = { pid: 20, ppid: 10, uid: 501, startedAt: 'Fri Oct  9 10:00:01 2026', executable: DESKTOP_APP.executable };
const ownMain = { pid: 30, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:02 2026', executable: DESKTOP_APP.executable };
const helper = '/fixture/Launcher.app/Contents/MacOS/Launcher';
const plan = { profileId: '12345678-abcd-4abc-8def-1234567890ab', home: '/fixture/home', desktopData: '/fixture/data', temporary: '/fixture/tmp', userHome: '/fixture/cli-user-home', app: { ...DESKTOP_APP } };
const application = {
  appPath: '/fixture/Codex · Research.app', bundleId: 'com.xenoflux.profile.12345678-abcd-4abc-8def-1234567890ab',
  executable: '/fixture/Codex · Research.app/Contents/MacOS/Codex',
};
const bootstrapExecutable = '/fixture/Codex · Research.app/Contents/MacOS/XfxProfileLauncher';
const copiedMain = { ...ownMain, executable: application.executable };
const inspected = async () => ({ ...DESKTOP_APP });
const opts = extra => ({ currentPid: 10, userInfo: () => ({ uid: 501, homedir: '/Users/test' }), inspectApp: inspected, ...extra });

test('boot observation accepts the bounded kernel timestamp and rejects unavailable or implausible values', async () => {
  const seconds = 1791547200;
  const now = () => seconds * 1000 + 10000;
  const result = async output => createDesktopInstanceRuntime(opts({ now, execFile: async (file, args, options) => {
    assert.equal(file, '/usr/sbin/sysctl');
    assert.deepEqual(args, ['-n', 'kern.boottime']);
    assert.ok(options.timeout > 0 && options.maxBuffer > 0);
    if (output instanceof Error) throw output;
    return output;
  } })).readBootTime();

  const stdout = `{ sec = ${seconds}, usec = 123456 } Fri Oct  9 12:00:00 2026\n`;
  assert.equal(await result({ stdout }), seconds * 1000 + 123.456);
  assert.equal(await result({ stdout, stderr: 'unexpected result' }), null);
  assert.equal(await result({ stdout: `{ sec = ${seconds}, usec = 1000000 }\n` }), null);
  assert.equal(await result({ stdout: `{ sec = ${seconds + 60}, usec = 0 }\n` }), null);
  assert.equal(await result({ stdout: String(seconds) }), null);
  assert.equal(await result(new Error('Operation not permitted')), null);
});

test('request receipt selects the opened main while ignoring simultaneous unrelated mains', async () => {
  let call, reads = 0;
  const child = { ...ownMain, pid: 31, ppid: 30, executable: '/fixture/Codex Helper' };
  const unrelated = { ...ownMain, pid: 40, startedAt: 'Fri Oct  9 10:00:04 2026' };
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => ++reads === 1 ? [self, caller] : [self, caller, copiedMain, child, unrelated],
    execFile: async (file, args, options) => { call = { file, args, options }; return { stdout: JSON.stringify({ pid: copiedMain.pid, executable: copiedMain.executable, startSeconds: Number(targetStartSeconds(copiedMain.startedAt)) }), stderr: '' }; },
  }));
  const result = await rt.open(plan, { helperExecutable: helper, application });
  assert.deepEqual(result, { main: copiedMain, processes: [copiedMain, child] });
  assert.equal(call.file, helper);
  assert.deepEqual(call.args, ['--open-app', application.appPath, '--home', '/fixture/home', '--desktop-data', '/fixture/data', '--user-home', '/Users/test', '--temporary', '/fixture/tmp', '--target-executable', application.executable]);
  assert.equal(call.options.timeout, 17000);
  assert.equal(call.options.env.HOME, '/Users/test');
});

test('dispatch rejects an updated installation until a new launch plan observes it', async () => {
  const previous = { ...DESKTOP_APP, version: '1.0', build: '1', asarSha256: 'a'.repeat(64) };
  const updated = { ...previous, version: '2.0', build: '2', asarSha256: 'b'.repeat(64) };
  let dispatched = false;
  const runtime = createDesktopInstanceRuntime(opts({
    inspectApp: async () => updated,
    processSnapshot: async () => dispatched ? [self, caller, copiedMain] : [self, caller],
    execFile: async () => {
      dispatched = true;
      return { stdout: JSON.stringify({ pid: copiedMain.pid, executable: copiedMain.executable,
        startSeconds: Number(targetStartSeconds(copiedMain.startedAt)) }), stderr: '' };
    },
  }));
  await assert.rejects(runtime.open({ ...plan, app: previous }, { helperExecutable: helper, application }), { code: 'APP_IDENTITY_CHANGED' });
  assert.equal(dispatched, false);
  assert.deepEqual((await runtime.open({ ...plan, app: updated }, { helperExecutable: helper, application })).main, copiedMain);
});

test('a receipt naming a preexisting main is refused', async () => {
  let calls = 0;
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => [self, caller, copiedMain],
    execFile: async () => { calls++; return { stdout: JSON.stringify({ pid: copiedMain.pid, executable: copiedMain.executable, startSeconds: Number(targetStartSeconds(copiedMain.startedAt)) }), stderr: '' }; },
  }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application }), { code: 'DESKTOP_OPEN_PREEXISTING' });
  assert.equal(calls, 1);
});

test('the signed route targets the inspected vendor app and identifies the new instance among shared executables', async () => {
  const shortcut = { ...application, executable: bootstrapExecutable };
  const stock = { ...ownMain, pid: 40 };
  const child = { ...ownMain, pid: 41, ppid: ownMain.pid, executable: '/usr/bin/profiles' };
  let launched = false;
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => launched ? [self, stock, ownMain, { ...child, executable: '(profiles)' }] : [self, stock],
    execFile: async (file, args) => {
      assert.equal(file, helper);
      if (args[0] === '--process-executable') {
        assert.deepEqual(args, ['--process-executable', String(child.pid), targetStartSeconds(child.startedAt)]);
        return { stdout: `${child.executable}\n`, stderr: '' };
      }
      assert.deepEqual(args, ['--open-signed-app', DESKTOP_APP.appPath, '--home', plan.home, '--desktop-data', plan.desktopData,
        '--user-home', '/Users/test', '--temporary', plan.temporary, '--target-executable', DESKTOP_APP.executable]);
      launched = true;
      return { stdout: JSON.stringify({ pid: ownMain.pid, executable: ownMain.executable,
        startSeconds: Number(targetStartSeconds(ownMain.startedAt)) }), stderr: '' };
    },
  }));
  assert.deepEqual(await rt.open(plan, { helperExecutable: helper, application: shortcut, signedShortcut: true }),
    { main: ownMain, processes: [ownMain, child] });
});

test('receipt mismatches report the exact differing identity and never adopt the process', async () => {
  let reads = 0;
  const start = Number(targetStartSeconds(copiedMain.startedAt)) - 5;
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => ++reads === 1 ? [self] : [self, copiedMain],
    execFile: async () => ({ stdout: JSON.stringify({ pid: copiedMain.pid, executable: copiedMain.executable, startSeconds: start }), stderr: '' }),
  }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application }), error => {
    assert.equal(error.code, 'DESKTOP_OPEN_RECEIPT_MISMATCH');
    assert.ok(error.message.includes(`start ${start}; observed PID ${copiedMain.pid}`));
    assert.ok(error.message.includes(`start ${targetStartSeconds(copiedMain.startedAt)}`));
    assert.deepEqual(error.remainingProcesses, [copiedMain]);
    return true;
  });
});

test('invalid helper receipt cannot be replaced by process-delta attribution', async () => {
  let reads = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => ++reads === 1 ? [self, caller] : [self, caller, copiedMain],
    execFile: async () => ({ stdout: 'not json', stderr: '' }) }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application }), { code: 'DESKTOP_OPEN_RECEIPT_INVALID' });
});

test('native launch errors retain macOS diagnostics without adopting a simultaneous main', async () => {
  let reads = 0;
  const cause = Object.assign(new Error('native helper exited'), {
    stderr: 'Unable to launch the requested profile instance: NSOSStatusErrorDomain (-10810): Launch failed.\n',
  });
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => ++reads === 1 ? [self, caller] : [self, caller, copiedMain],
    execFile: async () => { throw cause; },
  }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application }), error => {
    assert.equal(error.code, 'DESKTOP_OPEN_FAILED');
    assert.match(error.message, /NSOSStatusErrorDomain \(-10810\): Launch failed\./);
    assert.equal(error.cause, cause);
    return true;
  });
  assert.equal(reads, 1);
});

test('a killed native launch helper reports its timeout', async () => {
  const rt = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => [self, caller],
    execFile: async () => { throw Object.assign(new Error('timeout'), { killed: true, stderr: '' }); },
  }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application }), error =>
    error.code === 'DESKTOP_OPEN_FAILED' && error.message.includes('Native launch helper timed out.'));
});

test('open refuses a plan bound to a different inspected app before launching', async () => {
  let calls = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, caller], execFile: async () => { calls++; return { stdout: '' }; } }));
  await assert.rejects(rt.open({ ...plan, app: { ...DESKTOP_APP, appPath: '/other/Codex.app' } }, { helperExecutable: helper, application }), { code: 'APP_IDENTITY_CHANGED' });
  assert.equal(calls, 0);
});

test('Finder bootstrap authorizes only the exact bootstrap PID and waits for its same-PID exec', async () => {
  const bootstrap = { pid: 60, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:01 2026', executable: bootstrapExecutable };
  let rows = [{ ...self, ppid: bootstrap.pid }, bootstrap], authorized;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows, execFile: async () => assert.fail('bootstrap path must not invoke helper'),
    sleep: async () => {} }));
  const result = await rt.open(plan, {
    helperExecutable: helper, application, bootstrap,
    onBootstrapReady: async message => {
      authorized = message;
      rows = [{ ...self, ppid: bootstrap.pid }, { ...bootstrap, executable: application.executable },
        { pid: 61, ppid: bootstrap.pid, uid: 501, startedAt: 'Fri Oct  9 10:00:02 2026', executable: '/fixture/renderer' }];
    },
  });
  assert.deepEqual(authorized, { kind: 'xfx-profile-bootstrap', status: 'launch', profileId: plan.profileId, pid: 60 });
  assert.equal(result.main.pid, bootstrap.pid);
  assert.equal(result.main.executable, application.executable);
  assert.deepEqual(result.processes.map(row => row.pid), [60, 61]);
});

test('bootstrap refuses a changed identity before notifying the Finder caller', async () => {
  const bootstrap = { pid: 60, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:01 2026', executable: bootstrapExecutable };
  let notified = false;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [{ ...bootstrap, startedAt: 'Fri Oct  9 10:03:00 2026' }, self] }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application, bootstrap,
    onBootstrapReady: async () => { notified = true; } }), { code: 'PROCESS_IDENTITY_CHANGED' });
  assert.equal(notified, false);
});

test('bootstrap does not adopt another copied main when the authorized PID does not exec', async () => {
  const bootstrap = { pid: 60, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:01 2026', executable: bootstrapExecutable };
  const unrelated = { ...copiedMain, pid: 62 };
  let rows = [{ ...self, ppid: bootstrap.pid }, bootstrap], tick = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    now: () => tick, sleep: async ms => { tick += ms; rows = [{ ...self, ppid: bootstrap.pid }, bootstrap, unrelated]; }, openTimeoutMs: 2, pollIntervalMs: 1 }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application, bootstrap, onBootstrapReady: async () => {} }), { code: 'DESKTOP_OPEN_TIMEOUT' });
});

test('Finder bootstrap refuses a replaced PID even when the replacement has the expected vendor path', async () => {
  const bootstrap = { pid: 60, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:01 2026', executable: bootstrapExecutable };
  const replacement = { ...bootstrap, startedAt: 'Fri Oct  9 10:03:00 2026', executable: application.executable };
  let rows = [{ ...self, ppid: bootstrap.pid }, bootstrap];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows }));
  await assert.rejects(rt.open(plan, { helperExecutable: helper, application, bootstrap,
    onBootstrapReady: async () => { rows = [{ ...self, ppid: bootstrap.pid }, replacement]; } }), { code: 'PROCESS_IDENTITY_CHANGED' });
});

test('focus and graceful close target exact pid, executable, and start identity', async () => {
  const calls = [];
  let rows = [self, caller, ownMain];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async (...args) => { calls.push(args); return { stdout: '' }; }, sleep: async () => { rows = [self, caller]; } }));
  await rt.focus(ownMain, { helperExecutable: helper });
  const closed = await rt.close(ownMain, { helperExecutable: helper });
  assert.equal(closed.status, 'stopped');
  assert.equal(calls[0][0], helper);
  assert.deepEqual(calls[0][1], ['--focus-pid', '30', '--target-executable', DESKTOP_APP.executable, '--target-start-seconds', targetStartSeconds(ownMain.startedAt)]);
  assert.deepEqual(calls[1][1], ['--quit-pid', '30', '--target-executable', DESKTOP_APP.executable, '--target-start-seconds', targetStartSeconds(ownMain.startedAt)]);
});

test('close ignores dead zombie command labels after issuing one graceful quit', async () => {
  const child = { ...ownMain, pid: 31, ppid: ownMain.pid, executable: '/usr/bin/ditto' };
  let rows = [self, ownMain, child], quits = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async file => {
      if (file === helper) {
        quits++;
        rows = [self, { ...ownMain, state: 'Z', executable: '<defunct>' }, { ...child, state: 'Z', executable: '<defunct>' }];
      }
      return { stdout: '' };
    }, sleep: async () => {} }));
  const result = await rt.close(ownMain, { helperExecutable: helper });
  assert.deepEqual(result, { status: 'stopped', processes: [] });
  assert.equal(quits, 1);
});

test('close drains recorded children when quit helper loses a race with main exit', async () => {
  const child = { ...ownMain, pid: 31, ppid: ownMain.pid, executable: '/fixture/app-server' };
  let rows = [self, ownMain, child], helperCalls = 0, sleeps = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async file => {
      if (file === helper) {
        helperCalls++;
        rows = [self, child];
        throw Object.assign(new Error('target exited before helper validation'), { code: 1 });
      }
      return { stdout: '' };
    }, sleep: async () => { sleeps++; rows = [self]; } }));
  assert.deepEqual(await rt.close(ownMain, { helperExecutable: helper }), { status: 'stopped', processes: [] });
  assert.equal(helperCalls, 1);
  assert.equal(sleeps, 1);
});

test('after graceful quit close waits through unavailable argv without controlling or adopting its fallback label', async () => {
  let rows = [self, copiedMain], quits = 0, polls = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async () => { quits++; rows = [self, { ...copiedMain, executable: '(Codex)' }]; return { stdout: '' }; },
    sleep: async () => { polls++; rows = [self]; },
  }));
  assert.deepEqual(await rt.close(copiedMain, { helperExecutable: helper }), { status: 'stopped', processes: [] });
  assert.equal(quits, 1);
  assert.equal(polls, 1);
});

test('an unavailable argv label with a changed process start is still PID reuse', async () => {
  let rows = [self, copiedMain];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async () => { rows = [self, { ...copiedMain, startedAt: 'Fri Oct  9 10:03:00 2026', executable: '(Codex)' }]; return { stdout: '' }; },
  }));
  await assert.rejects(rt.close(copiedMain, { helperExecutable: helper }), { code: 'PROCESS_IDENTITY_CHANGED' });
});

test('an unavailable argv label keeps a close pending until it exits, timing out with the reservation intact', async () => {
  let rows = [self, copiedMain], tick = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows, now: () => tick,
    execFile: async () => { rows = [self, { ...copiedMain, executable: '(Codex)' }]; return { stdout: '' }; },
    sleep: async ms => { tick += ms; }, closeTimeoutMs: 2, pollIntervalMs: 1,
  }));
  await assert.rejects(rt.close(copiedMain, { helperExecutable: helper }), error => {
    assert.equal(error.code, 'DESKTOP_CLOSE_TIMEOUT');
    assert.deepEqual(error.remainingProcesses, [copiedMain]);
    return true;
  });
});

test('close records and drains a shutdown child inherited by launchd', async () => {
  const child = { ...copiedMain, pid: 31, ppid: copiedMain.pid, executable: '/fixture/shutdown-helper' };
  for (const executable of [copiedMain.executable, '(Codex)']) {
    let rows = [self, copiedMain], polls = 0, quits = 0;
    const recorded = [];
    const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
      execFile: async () => { quits++; rows = [self, { ...copiedMain, executable }, child]; return { stdout: '' }; },
      sleep: async () => { rows = ++polls === 1 ? [self, { ...child, ppid: 1 }] : [self]; },
    }));
    assert.deepEqual(await rt.close(copiedMain, {
      helperExecutable: helper, onTrackedProcesses: processes => recorded.push(processes),
    }), { status: 'stopped', processes: [] });
    assert.deepEqual(recorded, [[copiedMain], [copiedMain, child]]);
    assert.equal(polls, 2);
    assert.equal(quits, 1);
  }
});

test('close timeout retains a detached known child with or without available argv', async () => {
  const child = { ...copiedMain, pid: 31, ppid: copiedMain.pid, executable: '/fixture/shutdown-helper' };
  for (const executable of [child.executable, '(shutdown-helper)', 'shutdown-helper']) {
    const detached = { ...child, ppid: 1, executable };
    let rows = [self, copiedMain, child], tick = 0;
    const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows, now: () => tick,
      execFile: async () => { rows = [self, detached]; return { stdout: '' }; },
      sleep: async ms => { tick += ms; }, closeTimeoutMs: 2, pollIntervalMs: 1,
    }));
    await assert.rejects(rt.close(copiedMain, { helperExecutable: helper }), error => {
      assert.equal(error.code, 'DESKTOP_CLOSE_TIMEOUT');
      assert.deepEqual(error.remainingProcesses, [executable === child.executable ? detached : child]);
      return true;
    });
  }
});

test('close waits for a newly observed child with an unavailable executable path', async () => {
  const child = { ...copiedMain, pid: 31, ppid: copiedMain.pid, executable: '(profiles)' };
  let rows = [self, copiedMain], polls = 0;
  const tracked = [];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async (file, args) => {
      if (args[0] === '--process-executable') throw new Error('path unavailable');
      assert.deepEqual(args.slice(0, 2), ['--quit-pid', String(copiedMain.pid)]);
      rows = [self, copiedMain, child];
      return { stdout: '' };
    },
    sleep: async () => { rows = ++polls === 1 ? [self, { ...child, ppid: 1 }] : [self]; },
  }));
  assert.equal((await rt.close(copiedMain, { helperExecutable: helper,
    onTrackedProcesses: processes => tracked.push(processes) })).status, 'stopped');
  assert.deepEqual(tracked, [[copiedMain]]);
  assert.equal(polls, 2);
});

test('close preserves helper failure while the exact main remains live', async () => {
  let calls = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, ownMain],
    execFile: async () => { calls++; throw Object.assign(new Error('helper failed'), { code: 1 }); } }));
  await assert.rejects(rt.close(ownMain, { helperExecutable: helper }), { code: 'DESKTOP_QUIT_FAILED' });
  assert.equal(calls, 1);
});

test('an already exited zombie main is treated as stopped without a native quit request', async () => {
  let calls = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, { ...ownMain, state: 'Z', executable: '<defunct>' }],
    execFile: async () => { calls++; return { stdout: '' }; } }));
  assert.deepEqual(await rt.close(ownMain, { helperExecutable: helper }), { status: 'stopped', processes: [] });
  assert.equal(calls, 0);
});

test('close waits for a live child whose known main parent has exited, without signaling the zombie', async () => {
  const child = { ...ownMain, pid: 31, ppid: ownMain.pid, executable: '/fixture/app-server' };
  let rows = [self, { ...ownMain, state: 'Z', executable: '<defunct>' }, child], sleeps = 0, calls = 0;
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async () => { calls++; return { stdout: '' }; },
    sleep: async () => { if (++sleeps === 1) rows = [self, { ...ownMain, state: 'Z', executable: '<defunct>' }]; } }));
  assert.deepEqual(await rt.close(ownMain, { helperExecutable: helper }), { status: 'stopped', processes: [] });
  assert.equal(calls, 0);
});

test('live tracked executable changes remain explicit identity failures with field diagnostics', async () => {
  const child = { ...ownMain, pid: 31, ppid: ownMain.pid, executable: '/fixture/old-helper' };
  const changed = { ...child, executable: '/fixture/new-helper' };
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, ownMain, changed] }));
  const result = await rt.observe(ownMain, { trackedProcesses: [ownMain, child] });
  assert.equal(result.status, 'identity-changed');
  assert.deepEqual(result.identityChange.fields, ['executable']);
  assert.equal(result.identityChange.previous.executable, child.executable);
  assert.equal(result.identityChange.current.executable, changed.executable);
});

test('ps snapshot retains UTF-8 executable names, uses explicit UTC, and excludes non-owned sentinels and zombies', async () => {
  const rt = createDesktopInstanceRuntime(opts({ execFile: async (file, args, options) => {
    assert.equal(file, '/bin/ps');
    assert.deepEqual(args, ['-axo', 'pid=,ppid=,uid=,lstart=,state=,comm=']);
    assert.equal(options.env.LC_ALL, 'en_US.UTF-8');
    assert.equal(options.env.TZ, 'UTC');
    return { stdout: `10 1 501 Fri Oct  9 10:00:00 2026 S /usr/bin/node\n20 1 -2 Thu Oct 22 15:25:00 2026 Ss /usr/libexec/dhcp6d\n30 1 501 Fri Oct  9 10:00:02 2026 Z <defunct>\n60 1 501 Fri Oct  9 10:00:03 2026 S ${application.executable}\n` };
  } }));
  assert.deepEqual(await rt.snapshot(), [{ ...self, startedAt: `${self.startedAt} UTC` },
    { pid: 60, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:03 2026 UTC', executable: application.executable }]);
  assert.equal(targetStartSeconds('Fri Oct  9 10:00:03 2026 UTC'), String(Date.UTC(2026, 9, 9, 10, 0, 3) / 1000));
});

test('ps warnings and empty output cannot establish process absence', async () => {
  const stdout = '10 1 501 Fri Oct  9 10:00:00 2026 S /usr/bin/node\n';
  for (const result of [{ stdout, stderr: 'ps: incomplete process table' }, { stdout: '', stderr: '' }]) {
    const rt = createDesktopInstanceRuntime(opts({ execFile: async () => result }));
    await assert.rejects(rt.snapshot(), { code: 'PROCESS_INSPECTION_FAILED' });
  }
});

test('pid reuse and caller-ancestor targets are rejected before invoking helper', async () => {
  let calls = 0;
  const reused = { ...ownMain, startedAt: 'Fri Oct  9 10:02:00 2026' };
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, caller, reused], execFile: async () => { calls++; } }));
  await assert.rejects(rt.focus(ownMain, { helperExecutable: helper }), { code: 'PROCESS_IDENTITY_CHANGED' });
  assert.equal(calls, 0);
  const ancestorRt = createDesktopInstanceRuntime(opts({ currentPid: 99, processSnapshot: async () => [caller, { ...self, pid: 99, ppid: caller.pid }], execFile: async () => { calls++; } }));
  await assert.rejects(ancestorRt.focus(caller, { helperExecutable: helper }), { code: 'SELF_HOSTED' });
  assert.equal(calls, 0);
});

test('same-user filtering, timeout evidence, and numeric start conversion are bounded', async () => {
  const foreign = { ...ownMain, pid: 70, uid: 502 };
  const child = { ...ownMain, pid: 32, ppid: 30, executable: '/fixture/renderer' };
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, caller, ownMain, child, foreign],
    execFile: async () => ({ stdout: '' }), now: (() => { let n = 0; return () => n++; })(), sleep: async () => {} }));
  assert.deepEqual(await rt.snapshot(), [self, caller, ownMain, child]);
  await assert.rejects(rt.close(ownMain, { helperExecutable: helper }), e => e.code === 'DESKTOP_CLOSE_TIMEOUT' && e.remainingProcesses.some(r => r.pid === 32));
  assert.match(targetStartSeconds(ownMain.startedAt), /^\d+$/);
  assert.throws(() => targetStartSeconds('garbage'), { code: 'PROCESS_OBSERVATION_INVALID' });
});

test('idle resource inspection ignores sibling profile handles and rejects target handles', async () => {
  const home = '/fixture/profiles/selected', sibling = '/fixture/profiles/other';
  let lsofOutput = `p20\nf12\ncCodex\nu501\nn${sibling}/config.toml\n`;
  const holder = { pid: 90, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:10:00 2026', executable: DESKTOP_APP.executable };
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, holder],
    lstat: async path => ({ isDirectory: () => path === home, isSymbolicLink: () => false }), realpath: async path => path,
    execFile: async (file, args) => { assert.equal(file, '/usr/sbin/lsof'); assert.deepEqual(args, ['-nP', '-Fpcunt', '-u', '501']); return { stdout: lsofOutput, stderr: '' }; },
  }));
  assert.deepEqual(await rt.assertResourcesIdle([home]), { idle: true, processes: [] });
  lsofOutput = `p90\nf12\ncCodex\nu501\nn${home}/config.toml\n`;
  await assert.rejects(rt.assertResourcesIdle([home]), { code: 'RESOURCE_BUSY' });
});

test('resource inspection allows only the exact live review participant identity', async () => {
  const home = '/fixture/profiles/selected';
  const holder = { pid: 90, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:10:00 2026 UTC', executable: '/fixture/review-worker' };
  const makeRuntime = (process, lsofPid = process.pid) => createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, process],
    lstat: async path => ({ isDirectory: () => path === home, isSymbolicLink: () => false }), realpath: async path => path,
    execFile: async () => ({ stdout: `p${lsofPid}\nf12\ncCodex\nu501\nn${home}/config.toml\n`, stderr: '' }),
  }));

  const allowed = makeRuntime(holder);
  assert.deepEqual(await allowed.assertResourcesIdle([home], { allowedProcesses: [holder] }), { idle: true, processes: [holder] });

  const reused = makeRuntime({ ...holder, startedAt: 'Fri Oct  9 10:11:00 2026 UTC' });
  await assert.rejects(reused.assertResourcesIdle([home], { allowedProcesses: [holder] }), { code: 'RESOURCE_BUSY' });

  const unrelated = makeRuntime({ ...holder, pid: 91 }, 91);
  await assert.rejects(unrelated.assertResourcesIdle([home], { allowedProcesses: [holder] }), { code: 'RESOURCE_BUSY' });
});

test('one scan verifies a Desktop holder and rejects other writers anywhere in the shared resources', async () => {
  const home = '/fixture/home', data = '/fixture/desktop-data', ramLog = '/fixture/log.sqlite';
  const header = pid => `p${pid}\ncCodex\nu501\n`;
  const handle = path => `f12\ntREG\nn${path}\n`;
  let output = header(ownMain.pid) + handle(`${home}/state.sqlite`), scans = 0;
  const runtime = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => [self, ownMain],
    lstat: async path => ({ isDirectory: () => path !== ramLog, isSymbolicLink: () => false }),
    realpath: async path => path,
    execFile: async (_file, args) => {
      scans++;
      assert.deepEqual(args, ['-nP', '-Fpcunt', '-u', '501']);
      return { stdout: output, stderr: '' };
    },
  }));
  const check = () => runtime.assertResourcesIdle([home, data, ramLog], { allowedProcesses: [ownMain], profileHome: home,
    requiredHolderPath: data });
  await assert.rejects(check(), { code: 'CODEX_HOLDER_UNVERIFIED' });
  output += handle(`${data}/LOCK`);
  assert.deepEqual(await check(), { idle: true, processes: [ownMain] });
  output += header(self.pid) + handle(ramLog);
  await assert.rejects(check(), { code: 'RESOURCE_BUSY' });
  assert.equal(scans, 3);
});

test('one inventory shares resource observations without reusing them for a later inventory or action', async () => {
  const first = '/fixture/first', next = '/fixture/next';
  let scanned = 0, path = first;
  const runtime = createDesktopInstanceRuntime(opts({
    processSnapshot: async () => [self],
    lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    realpath: async path => path,
    execFile: async () => {
      scanned++;
      return { stdout: `p${self.pid}\ncCLI\nu501\nf12\ntREG\nn${path}/store.db\n`, stderr: '' };
    },
  }));
  const display = runtime.createDisplayResourceInspector();
  await assert.rejects(display([first]), { code: 'RESOURCE_BUSY' });
  path = next;
  assert.deepEqual(await display([next]), { idle: true, processes: [] });
  assert.equal(scanned, 1);
  await assert.rejects(runtime.createDisplayResourceInspector()([next]), { code: 'RESOURCE_BUSY' });
  await assert.rejects(runtime.assertResourcesIdle([next]), { code: 'RESOURCE_BUSY' });
  assert.equal(scanned, 3);
});

test('passive plugin-cache references allow launch but every active database handle still blocks', async () => {
  const home = '/fixture/home', data = '/fixture/desktop-data';
  const cache = `${home}/plugins/cache/chrome/extension-host`;
  const holder = { ...ownMain, executable: `${cache}/ChatGPT for Chrome` };
  const header = `p${holder.pid}\ncChatGPT for Chrome\nu501\n`;
  const passive = `f9\ntNPOLICY\nn\nfcwd\nn${cache}\nftxt\nn${holder.executable}\n`;
  let extra = '', scanCalls = 0;
  const aliases = new Map();
  const rt = createDesktopInstanceRuntime(opts({
    lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    realpath: async path => aliases.get(path) ?? path,
    processSnapshot: async () => [self, holder],
    execFile: async (_file, args) => {
      scanCalls++;
      assert.deepEqual(args, ['-nP', '-Fpcunt', '-u', '501']);
      return { stdout: header + passive + extra, stderr: '' };
    },
  }));
  const check = () => rt.assertResourcesIdle([home, data], { profileHome: home });
  assert.deepEqual(await check(), { idle: true, processes: [] });
  assert.equal(scanCalls, 1, 'one complete scan covers both resource trees');
  for (const path of [`${home}/state_5.sqlite`, `${home}/state_5.sqlite-wal`, `${home}/state_5.sqlite-shm`,
    `${home}/logs_1.sqlite`, `${home}/sessions/thread.jsonl`, `${data}/Local Storage/leveldb/LOCK`,
    `${cache}/plugin.sqlite`, `${home}/plugins/cache-other/plugin.sqlite`]) {
    for (const descriptor of ['12', 'txt']) {
      extra = `f${descriptor}\nn${path}\n`;
      await assert.rejects(check(), e => e.code === 'RESOURCE_BUSY' && e.remainingProcesses[0].pid === holder.pid,
        `${descriptor} reference to ${path} must remain busy in the same Chrome process`);
    }
  }
  extra = `f12\nn${holder.executable}\n`;
  await assert.rejects(check(), { code: 'RESOURCE_BUSY' });
  extra = '';
  aliases.set(holder.executable, `${home}/state_5.sqlite`);
  await assert.rejects(check(), { code: 'RESOURCE_BUSY' });
  aliases.clear();
  await assert.rejects(rt.assertResourcesIdle([home, data]), { code: 'RESOURCE_BUSY' });
  await assert.rejects(rt.assertResourcesIdle([home], { profileHome: data }), { code: 'INVALID_RESOURCE_PATHS' });
});

test('directory scans never accept partial output, warnings, missing descriptors, timeouts or overflow as idle', async () => {
  const home = '/fixture/home', executable = `${home}/plugins/cache/chrome/host`;
  const stdout = `p30\ncChrome\nu501\nftxt\nn${executable}\n`;
  const base = { lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }), realpath: async path => path,
    processSnapshot: async () => [self, { ...ownMain, executable }] };
  const failures = [
    { code: 1, stdout, stderr: '' }, { code: 1, stdout: '', stderr: '' },
    { code: 'ETIMEDOUT' }, { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout, stderr: '' },
  ];
  for (const failure of failures) {
    const rt = createDesktopInstanceRuntime(opts({ ...base, execFile: async () => { throw Object.assign(new Error(), failure); } }));
    await assert.rejects(rt.assertResourcesIdle([home], { profileHome: home }), { code: 'RESOURCE_INSPECTION_FAILED' });
  }
  for (const output of [{ stdout, stderr: 'lsof: permission denied' },
    { stdout: stdout + 'f12\n', stderr: '' }, { stdout: stdout.replace('ftxt\n', 'ftxt\nf12\n'), stderr: '' }]) {
    const rt = createDesktopInstanceRuntime(opts({ ...base, execFile: async () => output }));
    await assert.rejects(rt.assertResourcesIdle([home], { profileHome: home }), { code: 'RESOURCE_INSPECTION_FAILED' });
  }
});

test('native cache working directory permits launch while real database and sidecar handles still block', { skip: process.platform !== 'darwin' }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'xfx-cache-handles-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cache = join(home, 'plugins', 'cache', 'fixture');
  await mkdir(cache, { recursive: true });
  const runtime = createDesktopInstanceRuntime();
  for (const database of [null, 'state_5.sqlite', 'state_5.sqlite-wal', 'state_5.sqlite-shm']) {
    const handle = database && await open(join(home, database), 'w');
    let child;
    try {
      child = spawn('/bin/sleep', ['30'], { cwd: cache, stdio: ['ignore', 'ignore', 'ignore', ...(handle ? [handle.fd] : [])] });
      await once(child, 'spawn');
    } finally { if (handle) await handle.close(); }
    const stopped = once(child, 'exit');
    try {
      if (database) await assert.rejects(runtime.assertResourcesIdle([home], { profileHome: home }),
        e => e.code === 'RESOURCE_BUSY' && e.remainingProcesses.some(row => row.pid === child.pid));
      else assert.deepEqual(await runtime.assertResourcesIdle([home], { profileHome: home }), { idle: true, processes: [] });
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await stopped; } }
  }
});

test('resource inspection treats absent paths as idle and incomplete lsof evidence as a refusal', async () => {
  const missing = createDesktopInstanceRuntime(opts({ lstat: async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); } }));
  assert.deepEqual(await missing.assertResourcesIdle(['/fixture/missing']), { idle: true, processes: [] });
  const home = '/fixture/home';
  const broken = createDesktopInstanceRuntime(opts({ lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    realpath: async path => path, execFile: async () => { throw Object.assign(new Error(), { code: 1, stdout: '', stderr: 'lsof: permission denied' }); } }));
  await assert.rejects(broken.assertResourcesIdle([home]), e => e.code === 'RESOURCE_INSPECTION_FAILED'
    && /lsof for \/fixture\/home: exit status 1 \(permission denied\)/.test(e.message));
  const unobserved = createDesktopInstanceRuntime(opts({ lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    realpath: async path => path, execFile: async () => ({ stdout: 'p999\ncCodex\nu501\nn/fixture/home/config.toml\n', stderr: '' }),
    processSnapshot: async () => [self] }));
  await assert.rejects(unobserved.assertResourcesIdle([home]), e => e.code === 'RESOURCE_INSPECTION_FAILED'
    && /process snapshot for \/fixture\/home: holder PID 999 was absent/.test(e.message));
});

test('exit-1 exact-file listings identify blockers without ever proving idle from partial rows', async () => {
  const home = '/fixture/home';
  const holder = { ...ownMain, executable: '/fixture/Code Helper (Plugin)' };
  let stdout = `p${holder.pid}\ncCode Helper (Plugin)\nu501\nf12\nn${home}\n`, stderr = '';
  const rt = createDesktopInstanceRuntime(opts({
    lstat: async () => ({ isDirectory: () => false, isSymbolicLink: () => false }), realpath: async path => path,
    processSnapshot: async () => [self, holder],
    execFile: async () => { throw Object.assign(new Error(), { code: 1, stdout, stderr }); },
  }));
  await assert.rejects(rt.assertResourcesIdle([home]), e => {
    assert.equal(e.code, 'RESOURCE_BUSY');
    assert.match(e.message, /then retry/);
    assert.ok(e.message.includes(`Code Helper (Plugin) (PID ${holder.pid})`));
    assert.deepEqual(e.remainingProcesses, [holder]);
    return true;
  });
  await assert.rejects(rt.assertResourcesIdle([home], { allowedProcesses: [holder] }), { code: 'RESOURCE_INSPECTION_FAILED' });
  stdout = `p${holder.pid}\ncCode Helper (Plugin)\nu501\nf12\nn/fixture/sibling\n`;
  await assert.rejects(rt.assertResourcesIdle([home]), { code: 'RESOURCE_INSPECTION_FAILED' });
  stdout = 'p30x\ncCode\nu501\nn/fixture/home\n';
  await assert.rejects(rt.assertResourcesIdle([home]), { code: 'RESOURCE_INSPECTION_FAILED' });
  stdout = '';
  assert.deepEqual(await rt.assertResourcesIdle([home]), { idle: true, processes: [] });
  stderr = 'lsof: permission denied';
  await assert.rejects(rt.assertResourcesIdle([home]), { code: 'RESOURCE_INSPECTION_FAILED' });
});

test('resource inspection diagnostics identify path validation and malformed lsof fields safely', async () => {
  const home = '/fixture/home';
  const base = { lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }), realpath: async path => path };
  const lstatFailure = createDesktopInstanceRuntime({ ...opts(), ...base,
    lstat: async () => { throw Object.assign(new Error('private detail'), { code: 'EACCES' }); } });
  await assert.rejects(lstatFailure.assertResourcesIdle([home]), e => e.code === 'RESOURCE_INSPECTION_FAILED'
    && /lstat for \/fixture\/home: EACCES/.test(e.message) && !e.message.includes('private detail'));
  const malformed = createDesktopInstanceRuntime({ ...opts(), ...base,
    execFile: async () => ({ stdout: 'p999x\ncCodex\nu501\nn/fixture/home/file\n', stderr: '' }) });
  await assert.rejects(malformed.assertResourcesIdle([home]), e => e.code === 'RESOURCE_INSPECTION_FAILED'
    && /lsof fields for \/fixture\/home: invalid PID field/.test(e.message));
});

test('resource inspection reports canonicality, realpath, lsof timeout, and warning stages', async () => {
  const home = '/fixture/home';
  const lstat = async () => ({ isDirectory: () => false, isSymbolicLink: () => false });
  const makeRuntime = overrides => createDesktopInstanceRuntime({ ...opts(), lstat,
    realpath: async path => path, execFile: async () => ({ stdout: '', stderr: '' }), ...overrides });
  const cases = [
    [makeRuntime({ realpath: async () => { throw Object.assign(new Error(), { code: 'EIO' }); } }), /realpath for \/fixture\/home: EIO/],
    [makeRuntime({ realpath: async () => '/fixture/elsewhere' }), /canonicality check for \/fixture\/home: resolved to \/fixture\/elsewhere/],
    [makeRuntime({ execFile: async () => { throw Object.assign(new Error('private timeout'), { code: 'ETIMEDOUT' }); } }), /lsof for \/fixture\/home: timed out/],
    [makeRuntime({ execFile: async () => ({ stdout: '', stderr: 'private warning text' }) }), /lsof output for \/fixture\/home: reported warnings/],
  ];
  for (const [rt, expected] of cases) await assert.rejects(rt.assertResourcesIdle([home]), e =>
    e.code === 'RESOURCE_INSPECTION_FAILED' && expected.test(e.message) && !e.message.includes('private'));
});

test('observe retains tracked app-server identity after the main exits', async () => {
  const server = { pid: 33, ppid: 30, uid: 501, startedAt: 'Fri Oct  9 10:00:03 2026', executable: '/fixture/app-server' };
  let rows = [self, ownMain, server];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows, execFile: async () => ({ stdout: '' }) }));
  rows = [self, { ...server, ppid: 1 }];
  const result = await rt.observe(ownMain, { trackedProcesses: [ownMain, server] });
  assert.equal(result.status, 'running');
  assert.equal(result.orphaned, true);
  assert.deepEqual(result.processes.map(row => row.pid), [33]);
});

test('observe keeps a formerly owned helper that escaped the live main tree', async () => {
  const server = { pid: 33, ppid: 55, uid: 501, startedAt: 'Fri Oct  9 10:00:03 2026', executable: '/fixture/app-server' };
  const unrelated = { pid: 55, ppid: 1, uid: 501, startedAt: 'Fri Oct  9 10:00:06 2026', executable: '/fixture/unrelated' };
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => [self, ownMain, server, unrelated] }));
  const result = await rt.observe(ownMain, { trackedProcesses: [ownMain, server] });
  assert.equal(result.status, 'running');
  assert.equal(result.orphaned, true);
  assert.deepEqual(result.processes.map(row => row.pid), [30, 33]);
});

test('closing one profile ignores another profile main', async () => {
  const other = { ...ownMain, pid: 40, startedAt: 'Fri Oct  9 10:00:04 2026' };
  let rows = [self, ownMain, other];
  const rt = createDesktopInstanceRuntime(opts({ processSnapshot: async () => rows,
    execFile: async () => ({ stdout: '' }), sleep: async () => { rows = [self, other]; } }));
  await rt.observe(ownMain);
  await rt.observe(other);
  assert.equal((await rt.close(ownMain, { helperExecutable: helper })).status, 'stopped');
  assert.deepEqual(rows.map(row => row.pid), [10, 40]);
});
