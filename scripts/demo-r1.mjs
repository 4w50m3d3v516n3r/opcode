// Writes a small CMake project that shows every R1 refactoring, the
// refusals and warnings of REFACTORING_SPEC §4, and the build check with
// Roll back. The steps are in DEMO.md in the project.
//
//   node scripts/demo-r1.mjs [folder]     (default: %TEMP%\opcode-r1-demo)
//
// The folder must be new or empty: the script never overwrites anything.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(tmpdir(), 'opcode-r1-demo'));
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`${dir} is not empty; give a new folder.`);
  process.exit(1);
}

const files = {
  'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(r1demo CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
enable_testing()

add_library(shapes src/shape.cpp)
target_include_directories(shapes PUBLIC src)

add_executable(r1demo src/main.cpp)
target_link_libraries(r1demo shapes)

add_executable(shape_test tests/shape_test.cpp)
target_link_libraries(shape_test shapes)
add_test(NAME shape COMMAND shape_test)
# The report's text is part of what is tested (step 9).
add_test(NAME report COMMAND r1demo)
set_tests_properties(report PROPERTIES PASS_REGULAR_EXPRESSION "total = 76")
`,
  'src/shape.h': `#pragma once

struct Rect {
  int w, h;
};

inline int area(const Rect &r) { return r.w * r.h; }
int perimeter(const Rect &r);

// Used nowhere.
int legacy_scale(int v);
`,
  'src/shape.cpp': `#include "shape.h"

int perimeter(const Rect &r) { return 2 * (r.w + r.h); }
int legacy_scale(int v) { return v * 10; }
`,
  'src/units.h': `#pragma once

inline double to_cm(double inches) { return inches * 2.54; }
`,
  'src/main.cpp': `#include <cstdio>

#include "shape.h"
#include "units.h"

#define SHOW(x) std::printf(#x " = %d\\n", (x))
#define LOG_SIDES() std::printf("sides %d\\n", sides)

static int sides = 4;

int main() {
  Rect r{4, 5};
  int total = area(r) * 2 + perimeter(r) * 2;
  SHOW(total);
#ifdef VERBOSE
  std::printf("rect %d x %d\\n", r.w, r.h);
#endif
  std::printf("%.2f cm\\n", to_cm(r.w));
  LOG_SIDES();
  return sides == 4 ? 0 : 1;
}
`,
  'tests/shape_test.cpp': `#include "shape.h"

int main() {
  Rect r{2, 3};
  return area(r) == 6 && perimeter(r) == 10 ? 0 : 1;
}
`,
  'DEMO.md': `# Opcode R1 demo

Open this folder (File > Open Folder), build once (F7) so the build has a
baseline, then follow the steps. **Edit > Undo Refactoring** after each step
brings the project back, or keep the changes and go on: the steps do not
depend on each other unless they say so.

1. **Rename in place.** In \`src/shape.h\`, put the cursor on \`perimeter\`,
   press F2 and type \`outline\`: every use changes as you type, in
   \`shape.cpp\`, \`main.cpp\` and \`tests/shape_test.cpp\`. Enter applies it;
   the build and \`ctest\` run and stay green.
2. **Inactive \`#ifdef\`.** Rename the field \`w\` of \`Rect\` (F2, then
   Shift+Enter for the preview). The use inside \`#ifdef VERBOSE\` in
   \`main.cpp\` is listed as a warning, unchecked: no configuration compiles
   it.
3. **Macro body.** Rename \`sides\` in \`main.cpp\`. \`LOG_SIDES\` names it in
   its body: a \`macro\` warning, and that change is offered unchecked.
4. **Safe Delete.** Put the cursor on \`legacy_scale\` in \`shape.h\` and press
   Alt+Delete: the declaration and the definition go. On \`area\` instead, it
   refuses and lists where \`area\` is used.
5. **Extract Variable / Inline.** In \`main.cpp\`, select
   \`perimeter(r) * 2\` and press Ctrl+Alt+V (name it \`border\`). Then put the
   cursor on \`border\` and press Ctrl+R Ctrl+I: the line is back as it was.
6. **Move Definition to Source.** On \`area\` in \`shape.h\`: Edit > Refactor >
   Move Definition to Source. The body moves into \`shape.cpp\`; \`shape.h\`
   keeps the declaration.
7. **Create Matching Source.** Open \`src/units.h\`: Edit > Refactor > Create
   Matching Source. \`src/units.cpp\` gets the body of \`to_cm\` and is added to
   \`add_library(shapes …)\` in \`CMakeLists.txt\`, next to \`shape.cpp\`.
8. **Move to File / Move to Namespace.** On \`Rect\`: Move to File…,
   \`src/rect.h\`. \`shape.h\` now includes it. On \`perimeter\`: Move to
   Namespace…, \`geo\`. Its uses become \`geo::perimeter\`.
9. **Verification and Roll back.** Rename \`total\` in \`main.cpp\` to \`sum\`.
   \`SHOW\` turns its argument into a string, so the preview shows a
   \`macroStringified\` warning: the program will print \`sum = 76\`. Apply
   it anyway. The build passes, but the \`report\` test (which expects
   \`total = 76\`) fails. Opcode shows the failure next to the change with
   **Roll back** and **Keep**. Roll back restores every file.
10. **Rename File.** Edit > Refactor > Rename or Move File… on \`shape.h\`,
    \`geometry.h\`: every \`#include "shape.h"\` follows.
11. **Refusal in generated code.** Put
    \`/* A Bison parser, made by GNU Bison 3.8.2.  */\` as the first line of
    \`units.h\` and rename \`to_cm\`: blocked, \`units.h\` was written by a
    generator.
`,
};

for (const [rel, text] of Object.entries(files)) {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
console.log(`Wrote the R1 demo project to ${dir}. The steps are in ${join(dir, 'DEMO.md')}.`);
