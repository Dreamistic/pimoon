// Windows x64 保留独立目录发行，其余主机走 Electron 原生打包。
const portable = process.platform === 'win32' && process.arch === 'x64';
process.argv = [process.execPath, 'scripts/build.mjs', 'desktop', ...(portable ? ['--dir'] : [])];
await import('./build.mjs');
if (portable) {
  process.argv = [process.execPath, 'scripts/build-pimoon-portable.mjs'];
  await import('./build-pimoon-portable.mjs');
}
