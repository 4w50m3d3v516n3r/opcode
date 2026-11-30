/* {{name}}: GCC extended inline assembly. Put the cursor in a function and run
   "Build: View Assembly Output" to see the code GCC generates around each asm
   statement, in Intel or AT&T syntax.

   Templates use dialect alternatives {AT&T | Intel}, so the code assembles
   with -masm=att (the default) and -masm=intel. */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* Outputs, inputs, clobbers: "=r" any register (write-only), "0" the same
   register as operand 0, "rm" register or memory, "=qm" a byte register or
   memory (setc), "cc" the flags change. */
static uint32_t add_with_carry(uint32_t a, uint32_t b, unsigned char *carry) {
    uint32_t sum;
    __asm__("{addl %3, %0|add %0, %3}\n\t"
            "setc %1"
            : "=r"(sum), "=qm"(*carry)
            : "0"(a), "rm"(b)
            : "cc");
    return sum;
}

/* Fixed registers: cpuid reads eax/ecx and writes eax, ebx, ecx, edx. */
static void cpu_vendor(char out[13]) {
    uint32_t a, b, c, d;
    __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(0), "c"(0));
    (void)a;
    memcpy(out, &b, 4);
    memcpy(out + 4, &d, 4);
    memcpy(out + 8, &c, 4);
    out[12] = '\0';
}

/* volatile: rdtsc has a side effect (the counter changes), so GCC must not
   merge or drop it. */
static uint64_t read_tsc(void) {
    uint32_t lo, hi;
    __asm__ volatile("rdtsc" : "=a"(lo), "=d"(hi));
    return ((uint64_t)hi << 32) | lo;
}

/* Named operands and a read-write operand ("+r"); %b[count] is the byte
   register (cl) of operand "count". */
static uint32_t rotate_left(uint32_t x, uint8_t count) {
    __asm__("{roll %b[count], %[x]|rol %[x], %b[count]}" : [x] "+r"(x) : [count] "c"(count) : "cc");
    return x;
}

static int lowest_set_bit(uint32_t x) {
    uint32_t index;
    if (!x) return -1;
    __asm__("{bsfl %1, %0|bsf %0, %1}" : "=r"(index) : "rm"(x) : "cc");
    return (int)index;
}

/* An empty asm with a "memory" clobber: a compiler barrier. */
static void compiler_barrier(void) { __asm__ volatile("" ::: "memory"); }

int main(void) {
    unsigned char carry;
    uint32_t s = add_with_carry(0xFFFFFFF0u, 0x20u, &carry);
    printf("add_with_carry(0xFFFFFFF0, 0x20) = 0x%08X, carry %u\n", s, carry);

    char vendor[13];
    cpu_vendor(vendor);
    printf("cpuid vendor                     = %s\n", vendor);

    uint64_t t0 = read_tsc();
    compiler_barrier();
    uint64_t t1 = read_tsc();
    printf("rdtsc delta                      = %llu cycles\n", (unsigned long long)(t1 - t0));

    printf("rotate_left(0x80000001, 4)       = 0x%08X\n", rotate_left(0x80000001u, 4));
    printf("lowest_set_bit(0x50)             = %d\n", lowest_set_bit(0x50));
    return 0;
}
