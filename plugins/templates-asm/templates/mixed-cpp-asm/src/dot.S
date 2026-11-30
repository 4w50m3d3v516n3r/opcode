/* GAS half of the mixed C++/assembly sample (Intel syntax, Win64 ABI). */
    .intel_syntax noprefix
    .text

/* int64_t dot_i32_gas(const int32_t *a (rcx), const int32_t *b (rdx),
                       size_t count (r8)) - a leaf using volatile registers. */
    .globl dot_i32_gas
    .def dot_i32_gas; .scl 2; .type 32; .endef
    .seh_proc dot_i32_gas
dot_i32_gas:
    .seh_endprologue
    xor eax, eax
    test r8, r8
    jz 2f
1:  movsxd r9, dword ptr [rcx]
    movsxd r10, dword ptr [rdx]
    imul r9, r10
    add rax, r9
    add rcx, 4
    add rdx, 4
    dec r8
    jnz 1b
2:  ret
    .seh_endproc

/* double scale_sum_gas(const double *values (rcx), size_t count (rdx),
                        double factor (xmm2: the third argument slot))
   Accumulates in xmm6, which is non-volatile: saved in the prologue and
   described with .seh_savexmm. */
    .globl scale_sum_gas
    .def scale_sum_gas; .scl 2; .type 32; .endef
    .seh_proc scale_sum_gas
scale_sum_gas:
    sub rsp, 24                 /* 8 (return) + 24 = 32: [rsp] is 16-aligned */
    .seh_stackalloc 24
    movaps xmmword ptr [rsp], xmm6
    .seh_savexmm xmm6, 0
    .seh_endprologue
    xorpd xmm6, xmm6
    test rdx, rdx
    jz 2f
1:  movsd xmm0, qword ptr [rcx]
    mulsd xmm0, xmm2
    addsd xmm6, xmm0
    add rcx, 8
    dec rdx
    jnz 1b
2:  movapd xmm0, xmm6
    movaps xmm6, xmmword ptr [rsp]
    add rsp, 24
    ret
    .seh_endproc
