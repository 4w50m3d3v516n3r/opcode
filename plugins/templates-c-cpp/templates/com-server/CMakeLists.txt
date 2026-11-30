cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# In-process COM server: {{name}}.dll exporting the four Dll* entry points.
add_library({{name}} SHARED src/server.cpp src/server.def)
target_include_directories({{name}} PUBLIC include)
target_compile_definitions({{name}} PRIVATE UNICODE _UNICODE)
target_compile_options({{name}} PRIVATE -Wall -Wextra)
target_link_libraries({{name}} PRIVATE ole32 uuid advapi32)
set_target_properties({{name}} PROPERTIES PREFIX "")
target_link_options({{name}} PRIVATE -static-libgcc -static-libstdc++)

# Client: registers the server for the current user, creates the object
# through COM, calls it, and unregisters again.
add_executable({{name}}_client client/main.cpp)
target_include_directories({{name}}_client PRIVATE include)
target_compile_definitions({{name}}_client PRIVATE UNICODE _UNICODE)
target_link_libraries({{name}}_client PRIVATE ole32 uuid)
add_dependencies({{name}}_client {{name}})
