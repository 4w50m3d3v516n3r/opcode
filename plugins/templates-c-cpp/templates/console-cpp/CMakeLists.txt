cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_executable({{name}} src/main.cpp)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
# std::print's console support lives in libstdc++exp on MinGW-w64 (GCC 14+).
target_link_libraries({{name}} PRIVATE stdc++exp)

{{#staticRuntime}}
# Static GCC runtime: the program runs without MinGW DLLs next to it.
target_link_options({{name}} PRIVATE -static)
{{/staticRuntime}}
