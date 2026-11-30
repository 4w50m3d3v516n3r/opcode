cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C ASM_NASM)

set(CMAKE_C_STANDARD 17)

add_executable({{name}} src/bench.c src/dot.asm)
target_include_directories({{name}} PRIVATE src)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
