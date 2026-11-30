cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES C CXX ASM ASM_NASM)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Both assemblers in one library: .asm goes to NASM, .S to GNU as.
set_source_files_properties(src/sum.asm PROPERTIES LANGUAGE ASM_NASM)
set_source_files_properties(src/dot.S PROPERTIES LANGUAGE ASM)
add_library(asmfuncs STATIC src/sum.asm src/dot.S)
target_include_directories(asmfuncs PUBLIC include PRIVATE src)
# Two assembly languages in one target: name the linker language explicitly.
set_target_properties(asmfuncs PROPERTIES LINKER_LANGUAGE CXX)

add_executable({{name}} src/main.cpp)
target_link_libraries({{name}} PRIVATE asmfuncs)
target_compile_options({{name}} PRIVATE -Wall -Wextra)

enable_testing()
add_executable({{name}}_tests tests/test_asm.cpp)
target_link_libraries({{name}}_tests PRIVATE asmfuncs)
add_test(NAME {{name}}_tests COMMAND {{name}}_tests)
