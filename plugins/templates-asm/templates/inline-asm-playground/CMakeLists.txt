cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C)

set(CMAKE_C_STANDARD 17)

add_executable({{name}} src/playground.c)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
