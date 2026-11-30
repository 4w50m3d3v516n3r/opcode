cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library({{name}} STATIC src/stats.cpp)
target_include_directories({{name}} PUBLIC include)
target_compile_options({{name}} PRIVATE -Wall -Wextra)

enable_testing()
add_executable({{name}}_tests tests/test_stats.cpp)
{{#framework_gtest}}
find_package(GTest CONFIG REQUIRED)
target_link_libraries({{name}}_tests PRIVATE {{name}} GTest::gtest_main)
{{/framework_gtest}}
{{#framework_catch2}}
find_package(Catch2 3 CONFIG REQUIRED)
target_link_libraries({{name}}_tests PRIVATE {{name}} Catch2::Catch2WithMain)
{{/framework_catch2}}
add_test(NAME {{name}}_tests COMMAND {{name}}_tests)
