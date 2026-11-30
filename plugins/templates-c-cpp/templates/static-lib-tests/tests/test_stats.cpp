#include "{{name}}/stats.hpp"

#include <array>
{{#framework_gtest}}
#include <gtest/gtest.h>

TEST(Stats, Mean) {
    const std::array<double, 4> v{1, 2, 3, 4};
    EXPECT_DOUBLE_EQ({{nameIdent}}::mean(v), 2.5);
}

TEST(Stats, MedianOddAndEven) {
    const std::array<double, 3> odd{3, 1, 2};
    const std::array<double, 4> even{4, 1, 3, 2};
    EXPECT_DOUBLE_EQ({{nameIdent}}::median(odd), 2.0);
    EXPECT_DOUBLE_EQ({{nameIdent}}::median(even), 2.5);
}

TEST(Stats, StddevAndEmpty) {
    const std::array<double, 8> v{2, 4, 4, 4, 5, 5, 7, 9};
    EXPECT_DOUBLE_EQ({{nameIdent}}::stddev(v), 2.0);
    EXPECT_DOUBLE_EQ({{nameIdent}}::mean({}), 0.0);
}
{{/framework_gtest}}
{{#framework_catch2}}
#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

using Catch::Matchers::WithinRel;

TEST_CASE("mean") {
    const std::array<double, 4> v{1, 2, 3, 4};
    REQUIRE_THAT({{nameIdent}}::mean(v), WithinRel(2.5));
}

TEST_CASE("median of odd and even sizes") {
    const std::array<double, 3> odd{3, 1, 2};
    const std::array<double, 4> even{4, 1, 3, 2};
    REQUIRE_THAT({{nameIdent}}::median(odd), WithinRel(2.0));
    REQUIRE_THAT({{nameIdent}}::median(even), WithinRel(2.5));
}

TEST_CASE("stddev and empty input") {
    const std::array<double, 8> v{2, 4, 4, 4, 5, 5, 7, 9};
    REQUIRE_THAT({{nameIdent}}::stddev(v), WithinRel(2.0));
    REQUIRE({{nameIdent}}::mean({}) == 0.0);
}
{{/framework_catch2}}
