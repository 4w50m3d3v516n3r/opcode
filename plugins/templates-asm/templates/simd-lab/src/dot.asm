; Hand-written SIMD dot products (NASM, Win64 ABI).
; float dot_sse(const float *a (rcx), const float *b (rdx), size_t n (r8))
; float dot_avx(const float *a (rcx), const float *b (rdx), size_t n (r8))
; Result in xmm0. Only volatile registers are used (rax, rcx, rdx, r8,
; xmm0-xmm5 / ymm0-ymm3), so neither function needs a stack frame.
default rel
section .text
global dot_sse, dot_avx

dot_sse:
    xorps xmm0, xmm0
    xorps xmm1, xmm1
    mov rax, r8
    shr rax, 3                  ; blocks of 8 floats (two accumulators)
    jz .tail
.block:
    movups xmm2, [rcx]
    movups xmm3, [rcx + 16]
    movups xmm4, [rdx]
    movups xmm5, [rdx + 16]
    mulps xmm2, xmm4
    mulps xmm3, xmm5
    addps xmm0, xmm2
    addps xmm1, xmm3
    add rcx, 32
    add rdx, 32
    dec rax
    jnz .block
.tail:
    addps xmm0, xmm1
    movhlps xmm1, xmm0          ; horizontal sum of the four lanes
    addps xmm0, xmm1
    movaps xmm1, xmm0
    shufps xmm1, xmm1, 0x55
    addss xmm0, xmm1
    and r8, 7
    jz .done
.rest:
    movss xmm1, [rcx]
    mulss xmm1, [rdx]
    addss xmm0, xmm1
    add rcx, 4
    add rdx, 4
    dec r8
    jnz .rest
.done:
    ret

dot_avx:
    vxorps ymm0, ymm0, ymm0
    vxorps ymm1, ymm1, ymm1
    mov rax, r8
    shr rax, 4                  ; blocks of 16 floats (two accumulators)
    jz .tail
.block:
    vmovups ymm2, [rcx]
    vmovups ymm3, [rcx + 32]
    vmulps ymm2, ymm2, [rdx]
    vmulps ymm3, ymm3, [rdx + 32]
    vaddps ymm0, ymm0, ymm2
    vaddps ymm1, ymm1, ymm3
    add rcx, 64
    add rdx, 64
    dec rax
    jnz .block
.tail:
    vaddps ymm0, ymm0, ymm1
    vextractf128 xmm1, ymm0, 1
    vaddps xmm0, xmm0, xmm1
    vmovhlps xmm1, xmm0, xmm0
    vaddps xmm0, xmm0, xmm1
    vshufps xmm1, xmm0, xmm0, 0x55
    vaddss xmm0, xmm0, xmm1
    and r8, 15
    jz .done
.rest:
    vmovss xmm1, [rcx]
    vmulss xmm1, xmm1, [rdx]
    vaddss xmm0, xmm0, xmm1
    add rcx, 4
    add rdx, 4
    dec r8
    jnz .rest
.done:
    vzeroupper                  ; avoid AVX/SSE transition penalties in the caller
    ret
