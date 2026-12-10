# opcode-refactord: the refactoring engine's transformer (ADR-015, ADR-016).
# Built by the MSYS2 UCRT64 GCC against MSYS2's clang/llvm packages:
#   npm run build:refactord
cmake_minimum_required(VERSION 3.20)
project(opcode-refactord LANGUAGES CXX)

# The one place the LLVM version is pinned (ADR-016).
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/llvm-version.txt" OPCODE_LLVM_MAJOR)
string(STRIP "${OPCODE_LLVM_MAJOR}" OPCODE_LLVM_MAJOR)

find_package(LLVM REQUIRED CONFIG)
find_package(Clang REQUIRED CONFIG)
if(NOT LLVM_VERSION_MAJOR EQUAL OPCODE_LLVM_MAJOR)
  message(FATAL_ERROR
    "opcode-refactord is pinned to LLVM ${OPCODE_LLVM_MAJOR} (llvm-version.txt), "
    "found LLVM ${LLVM_PACKAGE_VERSION} at ${LLVM_DIR}")
endif()
message(STATUS "LLVM ${LLVM_PACKAGE_VERSION} (${LLVM_DIR})")

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# LLVM is built without RTTI.
if(NOT LLVM_ENABLE_RTTI)
  add_compile_options(-fno-rtti)
endif()

add_executable(opcode-refactord
  src/main.cpp
  src/rpc.cpp
  src/engine.cpp
  src/ast.cpp
  src/classes.cpp
  src/constants.cpp
  src/linkage.cpp
  src/recheck.cpp
  src/extract.cpp
  src/fields.cpp
  src/inline.cpp
  src/inline_function.cpp
  src/move.cpp
  src/move_file.cpp
  src/move_namespace.cpp
  src/signature.cpp
  src/includes.cpp
  src/rename.cpp
)
target_include_directories(opcode-refactord PRIVATE ${LLVM_INCLUDE_DIRS} ${CLANG_INCLUDE_DIRS})
# LLVM_DEFINITIONS is one string of -D flags.
separate_arguments(OPCODE_LLVM_DEFINITIONS NATIVE_COMMAND "${LLVM_DEFINITIONS}")
target_compile_options(opcode-refactord PRIVATE ${OPCODE_LLVM_DEFINITIONS})
target_compile_definitions(opcode-refactord PRIVATE OPCODE_LLVM_VERSION="${LLVM_PACKAGE_VERSION}")
# The shared libraries MSYS2 ships (libclang-cpp.dll, libLLVM-<major>.dll).
target_link_libraries(opcode-refactord PRIVATE clang-cpp LLVM)
if(OPCODE_REFACTORD_TESTING)
  target_compile_definitions(opcode-refactord PRIVATE OPCODE_REFACTORD_TESTING=1)
endif()
