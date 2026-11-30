#pragma once
#include <cstddef>
#include <cstdint>

extern "C" {
// NASM (src/sum.asm)
std::int64_t sum_i64_nasm(const std::int64_t* values, std::size_t count);
// Calls fn for every value and sums the results: a non-leaf assembly
// function that calls back into C++.
std::int64_t map_sum_nasm(const std::int64_t* values, std::size_t count, std::int64_t (*fn)(std::int64_t));

// GAS (src/dot.S)
std::int64_t dot_i32_gas(const std::int32_t* a, const std::int32_t* b, std::size_t count);
// Uses xmm6, a non-volatile register on Win64.
double scale_sum_gas(const double* values, std::size_t count, double factor);
}
