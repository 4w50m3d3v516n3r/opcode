cmake_minimum_required(VERSION 3.21)
# C first: CMake picks NASM's object format (win64/win32) from the C compiler.
project({{name}} LANGUAGES C ASM_NASM)

add_executable({{name}} WIN32 src/main.asm)
# GCC links the program against the C runtime (UCRT on x64).
set_target_properties({{name}} PROPERTIES LINKER_LANGUAGE C)
target_link_libraries({{name}} PRIVATE user32)
