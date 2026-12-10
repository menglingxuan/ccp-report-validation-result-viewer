// lib/reveal.js 单元测试：Launcher 候选（不依赖 PATH）、兜底链与错误传播（不真正启动文件管理器）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fileManagerCandidates, fileManagerAttempts, pickFileManager, openInFileManager, isNonInteractiveSession } from '../lib/reveal.js';

test('fileManagerCandidates：Windows 用 SystemRoot 绝对路径（不依赖 PATH），并带两个兜底', () => {
  assert.deepEqual(fileManagerCandidates('win32', { SystemRoot: 'D:\\Win' }),
    ['D:\\Win\\explorer.exe', 'D:\\Win\\System32\\rundll32.exe', 'D:\\Win\\System32\\cmd.exe']);
  assert.deepEqual(fileManagerCandidates('win32', { WINDIR: 'C:\\WINDOWS' })[0], 'C:\\WINDOWS\\explorer.exe');
  assert.deepEqual(fileManagerCandidates('win32', {})[0], 'C:\\Windows\\explorer.exe');
  assert.deepEqual(fileManagerCandidates('darwin', {}), ['/usr/bin/open', 'open']);
  assert.ok(fileManagerCandidates('linux', {}).includes('/usr/bin/xdg-open'));
});

test('fileManagerAttempts：Windows 三个候选的参数形态（explorer / rundll32 / cmd start）', () => {
  const a = fileManagerAttempts('win32', { SystemRoot: 'D:\\Win' });
  assert.equal(a.length, 3);
  assert.deepEqual(a[0].args('E:\\x y'), ['E:\\x y'], 'explorer 直接传目录（Node 负责加引号）');
  assert.deepEqual(a[1].args('E:\\x y'), ['url.dll,FileProtocolHandler', 'E:\\x y'], 'rundll32 需要协议处理器参数');
  assert.deepEqual(a[2].args('E:\\x y'), ['/c', 'start', '', 'E:\\x y'], 'cmd start 需要空标题占位');
});

test('isNonInteractiveSession：Windows 服务（SESSIONNAME=Services）判定为非交互会话', () => {
  assert.equal(isNonInteractiveSession('win32', { SESSIONNAME: 'Services' }), true);
  assert.equal(isNonInteractiveSession('win32', { SESSIONNAME: 'Console' }), false);
  assert.equal(isNonInteractiveSession('win32', {}), false);
  assert.equal(isNonInteractiveSession('linux', { SESSIONNAME: 'Services' }), false, '非 Windows 不适用');
});

test('pickFileManager：选第一个存在的候选，都不存在时回退首选', () => {
  assert.equal(pickFileManager('darwin', {}, (p) => p === '/usr/bin/open'), '/usr/bin/open');
  assert.equal(pickFileManager('linux', {}, () => false), '/usr/bin/xdg-open');
  assert.equal(pickFileManager('win32', { SystemRoot: 'D:\\Win' }, (p) => p === 'D:\\Win\\explorer.exe'), 'D:\\Win\\explorer.exe');
});

test('openInFileManager：成功时 resolve 实际使用的命令、detached 且 unref', async () => {
  let captured = null;
  const fakeSpawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.unref = () => { child.__unref = true; };
    captured = { cmd, args, opts, child };
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  const used = await openInFileManager('E:\\batches\\b1', {
    platform: 'win32', env: { SystemRoot: 'D:\\Win' }, exists: () => true, spawn: fakeSpawn,
  });
  assert.equal(used, 'D:\\Win\\explorer.exe');
  assert.deepEqual(captured.args, ['E:\\batches\\b1']);
  assert.equal(captured.opts.detached, true);
  assert.equal(captured.child.__unref, true, '应 unref 以免阻塞进程退出');
});

test('openInFileManager：explorer 起不来时自动降级到 rundll32（不再直接就失败）', async () => {
  const used = [];
  const fakeSpawn = (cmd) => {
    const child = new EventEmitter();
    child.unref = () => {};
    used.push(cmd);
    queueMicrotask(() => {
      if (/explorer\.exe$/i.test(cmd)) child.emit('error', Object.assign(new Error('spawn explorer.exe EPERM'), { code: 'EPERM' }));
      else child.emit('spawn');
    });
    return child;
  };
  const cmd = await openInFileManager('E:\\batches\\b1', {
    platform: 'win32', env: { SystemRoot: 'D:\\Win' }, exists: () => true, spawn: fakeSpawn,
  });
  assert.equal(cmd, 'D:\\Win\\System32\\rundll32.exe', 'explorer 失败后应用 rundll32');
  assert.deepEqual(used, ['D:\\Win\\explorer.exe', 'D:\\Win\\System32\\rundll32.exe'], '只试到第一个成功的为止');
});

test('openInFileManager：spawn 报错（如 ENOENT）时 reject，不再静默吞掉', async () => {
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit('error', new Error('spawn explorer.exe ENOENT')));
    return child;
  };
  await assert.rejects(
    () => openInFileManager('E:\\batches\\b1', { spawn: fakeSpawn, exists: () => true }),
    /ENOENT/,
  );
});

test('openInFileManager：spawn 同步抛异常时 reject', async () => {
  await assert.rejects(
    () => openInFileManager('E:\\batches\\b1', { spawn: () => { throw new Error('boom'); }, exists: () => true }),
    /boom/,
  );
});
