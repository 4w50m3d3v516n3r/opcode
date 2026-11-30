cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable({{name}} WIN32 src/main.cpp)
target_compile_definitions({{name}} PRIVATE _WIN32_WINNT=0x0A00 UNICODE _UNICODE)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
# d3dcompiler_47.dll ships with Windows 10 and 11.
target_link_libraries({{name}} PRIVATE d3d11 dxgi d3dcompiler_47)

{{#staticRuntime}}
# Static GCC runtime: the program runs without MinGW DLLs next to it.
target_link_options({{name}} PRIVATE -static)
{{/staticRuntime}}
