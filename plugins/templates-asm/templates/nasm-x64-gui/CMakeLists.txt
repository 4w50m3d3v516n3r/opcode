cmake_minimum_required(VERSION 3.21)
# C first: CMake picks NASM's object format (win64/win32) from the C compiler.
project({{name}} LANGUAGES C ASM_NASM)

add_executable({{name}} WIN32 src/main.asm)
# GCC links the program against the C runtime (UCRT on x64).
set_target_properties({{name}} PROPERTIES LINKER_LANGUAGE C)
# NASM looks for %include files in the build folder; point it at src/.
target_include_directories({{name}} PRIVATE src)
target_link_libraries({{name}} PRIVATE user32)
