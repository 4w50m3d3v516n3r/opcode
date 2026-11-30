cmake_minimum_required(VERSION 3.21)
# ASM = GNU as through gcc, so .S files go through the C preprocessor.
project({{name}} LANGUAGES C ASM)

add_executable({{name}} WIN32 src/main.S)
set_target_properties({{name}} PROPERTIES LINKER_LANGUAGE C)
target_link_libraries({{name}} PRIVATE user32)
