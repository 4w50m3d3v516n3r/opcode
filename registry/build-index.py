"""Regenerate registry/index.json: hashes of the first-party package files.

Run from the repository root:  python registry/build-index.py
(The output is generated, so Biome skips it; see biome.json.)
Third-party entries (archives) keep their pinned URL and SHA-256 here.
"""
import hashlib
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def files(pkg, ver):
    base = os.path.join(HERE, 'packages', pkg, ver)
    out = []
    for dp, _, fs in os.walk(base):
        for f in fs:
            full = os.path.join(dp, f)
            rel = os.path.relpath(full, base).replace(os.sep, '/')
            url = os.path.relpath(full, HERE).replace(os.sep, '/')
            with open(full, 'rb') as fh:
                digest = hashlib.sha256(fh.read()).hexdigest()
            out.append({'path': rel, 'url': url, 'sha256': digest})
    return sorted(out, key=lambda x: x['path'])


HOME = ''  # first-party packages ship with Opcode (registry/)
GCC = 'GCC 16.1 / GNU ld 2.46 (MSYS2 UCRT64)'
DATE = '2026-11-30'

index = {
    'version': 1,
    'packages': [
        {
            'name': 'opcode-gas-win64',
            'version': '1.0.0',
            'description': 'Win64 function helpers for GNU as: FUNC/PROLOGUE/EPILOGUE/ENDFUNC with SEH unwind '
            'directives (Intel and AT&T), plus Win32 constants for .S files.',
            'assembler': 'gas',
            'syntax': 'both',
            'arch': ['x64'],
            'license': 'MIT',
            'homepage': HOME,
            'source': {'files': files('opcode-gas-win64', '1.0.0')},
            'include': ['include'],
            'usage': '#include "opcode/win64-intel.inc" (or win64-att.inc) and "opcode/win32.h" in a .S file.',
            'verified': {'assembler': 'GNU as 2.46', 'linker': GCC, 'date': DATE},
        },
        {
            'name': 'opcode-nasm-win64',
            'version': '1.0.0',
            'description': 'Win64 function helpers for NASM: FUNC/PUSH_NONVOL/ALLOC_STACK/EPILOGUE/ENDFUNC emit '
            '.pdata/.xdata unwind data automatically, plus common Win32 constants.',
            'assembler': 'nasm',
            'arch': ['x64'],
            'license': 'MIT',
            'homepage': HOME,
            'source': {'files': files('opcode-nasm-win64', '1.0.0')},
            'include': ['include'],
            'usage': '%include "opcode/win64.inc" and "opcode/win32.inc".',
            'verified': {'assembler': 'NASM 3.01', 'linker': GCC, 'date': DATE},
        },
        {
            'name': 'nasmx',
            'version': '1.4-35f709b',
            'description': 'The NASMX macro library: PROC/INVOKE/IMPORT, structures, typedefs, and Win32/Win64 API '
            'include files (win32/*.inc).',
            'assembler': 'nasm',
            'arch': ['x64', 'x86'],
            'license': 'BSD-2-Clause',
            'homepage': 'https://github.com/thlorenz/nasmx',
            'source': {
                'archive': {
                    'url': 'https://codeload.github.com/thlorenz/nasmx/tar.gz/35f709b4088a3a7c0222e6b28e5453c6e95e4a26',
                    'sha256': '00c4124779adcfdcd8d9d6b52972d5c0fad4b48eb33a73a6aac1786a45c300dc',
                    'root': 'nasmx-35f709b4088a3a7c0222e6b28e5453c6e95e4a26/',
                }
            },
            'include': ['inc'],
            'cmake': ['target_compile_options({target} PRIVATE $<$<COMPILE_LANGUAGE:ASM_NASM>:-w-pp-macro-def-case-single>)'],
            'usage': "%include 'nasmx.inc' and %include 'win32/windows.inc'; declare functions with IMPORT, "
            'call them with INVOKE.',
            'verified': {'assembler': 'NASM 3.01 (old macro-case warnings silenced)', 'linker': GCC, 'date': DATE},
        },
    ],
}

with open(os.path.join(HERE, 'index.json'), 'w', encoding='utf-8', newline='\n') as f:
    f.write(json.dumps(index, indent=2) + '\n')
print(len(index['packages']), 'packages')
