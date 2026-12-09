// Builds opcode-refactord (ADR-015, ADR-016) with the MSYS2 UCRT64 GCC
// against MSYS2's clang/llvm packages, and deploys it to target/refactord
// with the DLLs it needs and Clang's builtin headers. npm run build ships that
// folder in the installer (tauri.refactord.conf.json).
//
//   npm run build:refactord [-- --testing]
//
// --testing builds the variant with debug/sleep, debug/crash and
// OPCODE_REFACTORD_CHECK_DELAY_MS for the tests, into target/refactord-testing,
// so it never reaches an installer.
//
// OPCODE_MSYS2_ROOT overrides C:\msys64.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const msys = process.env.OPCODE_MSYS2_ROOT ?? 'C:/msys64';
const prefix = join(msys, 'ucrt64');
const bin = join(prefix, 'bin');
const source = join(repo, 'core', 'opcode-refactord');
const testing = process.argv.includes('--testing');
const suffix = testing ? '-testing' : '';
const build = join(repo, 'target', `refactord-build${suffix}`);
const out = join(repo, 'target', `refactord${suffix}`);
const major = readFileSync(join(source, 'llvm-version.txt'), 'utf8').trim();

const need = [
  [join(prefix, 'lib', 'cmake', 'llvm', 'LLVMConfig.cmake'), 'mingw-w64-ucrt-x86_64-llvm'],
  [join(prefix, 'lib', 'cmake', 'clang', 'ClangConfig.cmake'), 'mingw-w64-ucrt-x86_64-clang'],
  [join(bin, 'g++.exe'), 'mingw-w64-ucrt-x86_64-gcc'],
  [join(bin, 'cmake.exe'), 'mingw-w64-ucrt-x86_64-cmake'],
  [join(bin, 'ninja.exe'), 'mingw-w64-ucrt-x86_64-ninja'],
];
const missing = need.filter(([f]) => !existsSync(f)).map(([, pkg]) => pkg);
if (missing.length) {
  console.error(`opcode-refactord needs MSYS2 packages that are not installed:\n  ${missing.join('\n  ')}`);
  console.error(`Install them with:\n  ${join(msys, 'usr', 'bin', 'pacman.exe')} -S --needed ${missing.join(' ')}`);
  process.exit(1);
}

const env = { ...process.env, PATH: `${bin};${process.env.PATH}`, MSYSTEM: 'UCRT64' };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', env });

run(join(bin, 'cmake.exe'), [
  '-S',
  source,
  '-B',
  build,
  '-G',
  'Ninja',
  '-DCMAKE_BUILD_TYPE=Release',
  `-DCMAKE_CXX_COMPILER=${join(bin, 'g++.exe')}`,
  `-DCMAKE_PREFIX_PATH=${prefix}`,
  `-DOPCODE_REFACTORD_TESTING=${testing ? 'ON' : 'OFF'}`,
]);
run(join(bin, 'cmake.exe'), ['--build', build]);

// Deploy: the executable, every DLL it loads from the MSYS2 environment
// (computed from the import tables), and Clang's builtin headers.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const exe = join(build, 'opcode-refactord.exe');
cpSync(exe, join(out, 'opcode-refactord.exe'));
const seen = new Set();
const queue = [exe];
while (queue.length) {
  const file = queue.pop();
  const dump = execFileSync(join(bin, 'objdump.exe'), ['-p', file], { env, maxBuffer: 64 * 1024 * 1024 }).toString();
  for (const [, dll] of dump.matchAll(/DLL Name: (\S+)/g)) {
    const key = dll.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const local = join(bin, dll);
    if (!existsSync(local)) continue; // a Windows DLL
    cpSync(local, join(out, dll));
    queue.push(local);
  }
}
const resources = join(prefix, 'lib', 'clang', major, 'include');
if (existsSync(resources)) cpSync(resources, join(out, 'clang-resource', 'include'), { recursive: true });
console.log(
  `opcode-refactord (LLVM ${major}) → ${out}: ${[...seen].filter((d) => existsSync(join(out, d))).length} DLLs`,
);
