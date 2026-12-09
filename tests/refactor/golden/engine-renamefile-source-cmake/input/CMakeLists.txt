cmake_minimum_required(VERSION 3.20)
project(app CXX)
# src/old_main.cpp is the entry point
add_executable(app src/old_main.cpp src/util.cpp)
target_sources(app PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src/old_main.cpp")
