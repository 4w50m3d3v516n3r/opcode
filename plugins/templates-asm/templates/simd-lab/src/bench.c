/* {{name}}: C reference vs hand-written SIMD (NASM SSE and AVX) dot products,
   with correctness checks and a small benchmark. Build in Release for
   meaningful numbers. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <windows.h>

float dot_sse(const float *a, const float *b, size_t n);
float dot_avx(const float *a, const float *b, size_t n);

static float dot_ref(const float *a, const float *b, size_t n) {
    float s = 0.0f;
    for (size_t i = 0; i < n; i++) s += a[i] * b[i];
    return s;
}

typedef float (*dot_fn)(const float *, const float *, size_t);

static double seconds(void) {
    static LARGE_INTEGER freq;
    LARGE_INTEGER now;
    if (!freq.QuadPart) QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&now);
    return (double)now.QuadPart / (double)freq.QuadPart;
}

static double bench(dot_fn f, const float *a, const float *b, size_t n, int reps) {
    volatile float sink = 0;
    double t0 = seconds();
    for (int r = 0; r < reps; r++) sink += f(a, b, n);
    (void)sink;
    return (seconds() - t0) * 1e9 / ((double)n * reps); /* ns per element */
}

static int close_enough(double x, double y) { return fabs(x - y) <= 1e-3 * fmax(1.0, fabs(y)); }

int main(void) {
    const int have_avx = __builtin_cpu_supports("avx");
    int failures = 0;

    /* Correctness, including sizes that exercise the scalar tails. */
    for (size_t n = 0; n <= 70; n++) {
        float a[70], b[70];
        double exact = 0;
        for (size_t i = 0; i < n; i++) {
            a[i] = (float)((int)(i * 7 % 13) - 6) / 4.0f;
            b[i] = (float)((int)(i * 5 % 11) - 5) / 2.0f;
            exact += (double)a[i] * b[i];
        }
        if (!close_enough(dot_sse(a, b, n), exact)) { printf("dot_sse wrong for n=%zu\n", n); failures++; }
        if (have_avx && !close_enough(dot_avx(a, b, n), exact)) { printf("dot_avx wrong for n=%zu\n", n); failures++; }
    }
    printf("correctness: %s\n", failures ? "FAILED" : "ok");

    const size_t n = 1u << 16;
    float *a = malloc(n * sizeof *a), *b = malloc(n * sizeof *b);
    if (!a || !b) return 1;
    for (size_t i = 0; i < n; i++) {
        a[i] = (float)(i % 17) * 0.25f;
        b[i] = (float)(i % 23) * 0.5f;
    }
    const int reps = 500;
    double ref = bench(dot_ref, a, b, n, reps);
    double sse = bench(dot_sse, a, b, n, reps);
    printf("%-10s %8.3f ns/element\n", "C", ref);
    printf("%-10s %8.3f ns/element  (%.1fx)\n", "NASM SSE", sse, ref / sse);
    if (have_avx) {
        double avx = bench(dot_avx, a, b, n, reps);
        printf("%-10s %8.3f ns/element  (%.1fx)\n", "NASM AVX", avx, ref / avx);
    } else {
        printf("%-10s not supported on this CPU\n", "NASM AVX");
    }
    free(a);
    free(b);
    return failures ? 1 : 0;
}
