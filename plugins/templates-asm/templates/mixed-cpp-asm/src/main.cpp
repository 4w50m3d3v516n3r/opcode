// {{name}}: a C++ host calling NASM and GAS functions (Win64 ABI demo).
#include <cstdio>
#include <vector>

#include "asmfuncs.h"

// Called back from assembly (map_sum_nasm).
extern "C" std::int64_t square(std::int64_t x) { return x * x; }

int main() {
    const std::vector<std::int64_t> values{1, 2, 3, 4, 5, 6, 7, 8, 9, 10};
    const std::vector<std::int32_t> a{1, -2, 3, -4};
    const std::vector<std::int32_t> b{5, 6, -7, 8};
    const std::vector<double> d{0.5, 1.5, 2.5};

    std::printf("sum_i64_nasm(1..10)        = %lld\n", static_cast<long long>(sum_i64_nasm(values.data(), values.size())));
    std::printf("map_sum_nasm(1..10, square) = %lld\n",
                static_cast<long long>(map_sum_nasm(values.data(), values.size(), square)));
    std::printf("dot_i32_gas(a, b)          = %lld\n", static_cast<long long>(dot_i32_gas(a.data(), b.data(), a.size())));
    std::printf("scale_sum_gas(d, 2.0)      = %.2f\n", scale_sum_gas(d.data(), d.size(), 2.0));
    return 0;
}
