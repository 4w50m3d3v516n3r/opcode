#include "{{name}}/stats.hpp"

#include <algorithm>
#include <cmath>
#include <numeric>
#include <vector>

namespace {{nameIdent}} {

double mean(std::span<const double> values) {
    if (values.empty()) return 0.0;
    return std::accumulate(values.begin(), values.end(), 0.0) / static_cast<double>(values.size());
}

double median(std::span<const double> values) {
    if (values.empty()) return 0.0;
    std::vector<double> v(values.begin(), values.end());
    std::sort(v.begin(), v.end());
    const auto n = v.size();
    return n % 2 ? v[n / 2] : (v[n / 2 - 1] + v[n / 2]) / 2.0;
}

double stddev(std::span<const double> values) {
    if (values.empty()) return 0.0;
    const double m = mean(values);
    double sum = 0.0;
    for (double x : values) sum += (x - m) * (x - m);
    return std::sqrt(sum / static_cast<double>(values.size()));
}

}  // namespace {{nameIdent}}
