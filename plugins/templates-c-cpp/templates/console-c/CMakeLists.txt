cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C)

set(CMAKE_C_STANDARD 17)
set(CMAKE_C_STANDARD_REQUIRED ON)

add_executable({{name}} src/main.c)
target_compile_options({{name}} PRIVATE -Wall -Wextra)

{{#staticRuntime}}
# Static GCC runtime: the program runs without MinGW DLLs next to it.
target_link_options({{name}} PRIVATE -static)
{{/staticRuntime}}
