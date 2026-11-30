cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable({{name}} src/main.cpp src/service.cpp)
target_compile_definitions({{name}} PRIVATE _WIN32_WINNT=0x0A00 UNICODE _UNICODE)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
target_link_libraries({{name}} PRIVATE advapi32)

{{#staticRuntime}}
# Static GCC runtime: the program runs without MinGW DLLs next to it.
target_link_options({{name}} PRIVATE -static)
{{/staticRuntime}}
