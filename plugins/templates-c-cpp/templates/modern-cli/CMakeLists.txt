cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(CLI11 CONFIG REQUIRED)
find_package(fmt CONFIG REQUIRED)
find_package(spdlog CONFIG REQUIRED)

add_executable({{name}} src/main.cpp)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
target_link_libraries({{name}} PRIVATE CLI11::CLI11 fmt::fmt spdlog::spdlog)
