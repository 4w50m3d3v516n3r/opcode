// Unit tests: every assembly function against a C++ reference, plus an
// exception thrown through map_sum_nasm (which needs correct unwind data).
#include <cmath>
#include <cstdio>
#include <numeric>
#include <random>
#include <stdexcept>
#include <vector>

#include "asmfuncs.h"

namespace {
int failures = 0;

void check(bool ok, const char* what, std::size_t n) {
    if (!ok) {
        std::printf("FAIL: %s (n = %zu)\n", what, n);
        ++failures;
    }
}

std::int64_t twice(std::int64_t x) { return 2 * x; }
std::int64_t throw_on_seven(std::int64_t x) {
    if (x == 7) throw std::runtime_error("seven");
    return x;
}
}  // namespace

extern "C" std::int64_t twice_c(std::int64_t x) { return twice(x); }
extern "C" std::int64_t throw_on_seven_c(std::int64_t x) { return throw_on_seven(x); }

int main() {
    std::mt19937_64 rng(42);
    std::uniform_int_distribution<std::int32_t> small(-1000, 1000);
    for (std::size_t n : {0u, 1u, 2u, 7u, 64u, 1000u}) {
        std::vector<std::int64_t> v(n);
        std::vector<std::int32_t> a(n), b(n);
        std::vector<double> d(n);
        for (std::size_t i = 0; i < n; ++i) {
            v[i] = small(rng);
            a[i] = small(rng);
            b[i] = small(rng);
            d[i] = small(rng) / 8.0;
        }
        const std::int64_t sum = std::accumulate(v.begin(), v.end(), std::int64_t{0});
        check(sum_i64_nasm(v.data(), n) == sum, "sum_i64_nasm", n);
        check(map_sum_nasm(v.data(), n, twice_c) == 2 * sum, "map_sum_nasm", n);
        std::int64_t dot = 0;
        for (std::size_t i = 0; i < n; ++i) dot += std::int64_t{a[i]} * b[i];
        check(dot_i32_gas(a.data(), b.data(), n) == dot, "dot_i32_gas", n);
        double ref = 0;
        for (double x : d) ref += x * 3.0;
        check(std::fabs(scale_sum_gas(d.data(), n, 3.0) - ref) < 1e-9, "scale_sum_gas", n);
    }

    // An exception from C++ through the NASM frame back to C++.
    const std::vector<std::int64_t> seq{1, 3, 5, 7, 9};
    bool caught = false;
    try {
        map_sum_nasm(seq.data(), seq.size(), throw_on_seven_c);
    } catch (const std::runtime_error&) {
        caught = true;
    }
    check(caught, "exception through map_sum_nasm", seq.size());

    std::printf("%s (%d failure%s)\n", failures ? "FAILED" : "all tests passed", failures, failures == 1 ? "" : "s");
    return failures ? 1 : 0;
}
