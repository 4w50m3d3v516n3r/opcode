cmake_minimum_required(VERSION 3.21)
project({{name}} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(net INTERFACE)
target_compile_definitions(net INTERFACE _WIN32_WINNT=0x0A00)
target_link_libraries(net INTERFACE ws2_32 mswsock)
{{#asio_boost}}
# Boost.Asio (header-only), via Boost's own CMake package.
find_package(Boost CONFIG REQUIRED)
target_link_libraries(net INTERFACE Boost::headers)
{{/asio_boost}}
{{#asio_standalone}}
# Standalone ASIO (header-only, from MSYS2's asio package).
target_compile_definitions(net INTERFACE ASIO_STANDALONE)
{{/asio_standalone}}

add_executable({{name}}_server src/server.cpp)
add_executable({{name}}_client src/client.cpp)
foreach(t {{name}}_server {{name}}_client)
    target_link_libraries(${t} PRIVATE net)
    target_compile_options(${t} PRIVATE -Wall -Wextra)
endforeach()
