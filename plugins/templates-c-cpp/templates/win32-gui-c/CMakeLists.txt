cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C RC)

set(CMAKE_C_STANDARD 17)

add_executable({{name}} WIN32 src/main.c res/app.rc)
# res/ holds resource.h, the icon and the manifest; windres looks there too.
target_include_directories({{name}} PRIVATE res)
target_compile_definitions({{name}} PRIVATE _WIN32_WINNT=0x0A00 WINVER=0x0A00
{{#unicode}}
    UNICODE _UNICODE
{{/unicode}}
)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
target_link_libraries({{name}} PRIVATE dwmapi gdi32)

{{#staticRuntime}}
# Static GCC runtime: the program runs without MinGW DLLs next to it.
target_link_options({{name}} PRIVATE -static)
{{/staticRuntime}}
