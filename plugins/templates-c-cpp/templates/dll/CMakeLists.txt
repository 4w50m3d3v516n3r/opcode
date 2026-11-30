cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C)

set(CMAKE_C_STANDARD 17)

# The DLL ({{name}}.dll, import library lib{{name}}.dll.a)
add_library({{name}} SHARED src/{{name}}.c{{#exports_def}} src/{{name}}.def{{/exports_def}})
target_include_directories({{name}} PUBLIC include)
{{#exports_declspec}}
target_compile_definitions({{name}} PRIVATE {{NAME_UPPER}}_BUILD)
{{/exports_declspec}}
target_compile_options({{name}} PRIVATE -Wall -Wextra)
set_target_properties({{name}} PROPERTIES PREFIX "")
{{#staticRuntime}}
target_link_options({{name}} PRIVATE -static-libgcc)
{{/staticRuntime}}

# A test program that loads the DLL through its import library.
add_executable({{name}}_test app/main.c)
target_link_libraries({{name}}_test PRIVATE {{name}})
target_compile_options({{name}}_test PRIVATE -Wall -Wextra)
