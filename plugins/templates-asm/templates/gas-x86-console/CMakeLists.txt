cmake_minimum_required(VERSION 3.21)
# ASM = GNU as through gcc, so .S files go through the C preprocessor.
project({{name}} LANGUAGES C ASM)

add_executable({{name}} src/main.S)
set_target_properties({{name}} PROPERTIES LINKER_LANGUAGE C)
