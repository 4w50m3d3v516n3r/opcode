# ADR-005: Opcode database sources and licensing

Status: Accepted (M1)

## Context

The spec asks for an offline x86/x86-64 opcode database (incl. SSE/AVX/AVX-512)
built from openly licensed machine-readable sources, with operand forms,
affected flags, CPUID requirements, latency/throughput and descriptions, and
the license of every source recorded. Researched at M1 (pages read, not from
memory):

| Source                                                 | What it has                                                          | License                                                               | Usable?                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Intel XED datafiles (`github.com/intelxed/xed`)        | every iclass, operands, extension, ISA set, CPUID bits, flag effects | Apache-2.0 (LICENSE and per-file headers)                             | **Yes**, with NOTICE                            |
| uops.info `instructions.xml`                           | latency/throughput per microarchitecture                             | **No license statement** on the site or download page                 | **No** (not redistributable without permission) |
| Intel SDM text                                         | descriptions                                                         | Intel copyright                                                       | **No**                                          |
| asm-dude data, Maratyszcza/Opcodes, asm-lsp docs store | descriptions                                                         | repo labels MIT/BSD, but the text appears derived from vendor manuals | **No** (provenance unclear)                     |

## Decision

1. **Generate the database from XED** at a pinned commit
   (`scripts/build-opcode-db.mjs`, pin `0bcb6237…`). The output
   (`plugins/asm-docs/data/x86.json`, ~320 KB, 1,909 mnemonics + 46 aliases)
   is committed together with `XED-NOTICE.txt`. It is regenerated only when
   the pin changes. The generator turns XED's encoding-level operands into
   Intel-manual notation (`r/m16/32/64, imm8`, `xmm {k}, xmm/m128`), merges
   register/memory pairs, separates APX (EVEX-promoted) forms, and adds
   condition-code synonyms (`jne`→`jnz`) and common aliases (`sal`→`shl`).
2. **Descriptions are original text** written for Opcode
   (`descriptions.json`, ~260 instructions; `reference.json` for registers,
   directives, prefixes and the Win64 ABI). Instructions without one get a
   generated summary from category and extension. No vendor text is copied.
3. **Latency/throughput is not shipped.** The docs pane links to uops.info instead. The project owner decided not to request permission (Q20); this is revisited only if an openly licensed source appears.
4. **Mnemonic families** (data / arith / control / simd / system) for syntax
   highlighting come from the same data, so grammars and docs never disagree.
   The generator writes them into the NASM and GAS grammar files.

## Consequences

- Coverage includes AVX-512, AVX10, AMX and APX on day one; updating means
  bumping one pin.
- The docs are less wordy than the SDM. Descriptions for more instructions can
  be added incrementally.
- The spec's "latency/throughput per microarchitecture" is deliberately not met (Q20); the UI says so and links to uops.info.
