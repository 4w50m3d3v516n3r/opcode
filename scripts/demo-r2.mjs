// Writes a small CMake project (a C++ program and a C program, each with a
// ctest test) that shows every R2 refactoring: change signature and its
// relatives, the class refactorings, named constants and the C
// refactorings, with the refusals of ADR-023 to ADR-025. The steps are in
// DEMO.md in the project.
//
//   node scripts/demo-r2.mjs [folder]     (default: %TEMP%\opcode-r2-demo)
//
// The folder must be new or empty: the script never overwrites anything.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(tmpdir(), 'opcode-r2-demo'));
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`${dir} is not empty; give a new folder.`);
  process.exit(1);
}

const files = {
  'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(r2demo C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_C_STANDARD 17)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
enable_testing()

add_executable(r2demo src/main.cpp src/geometry.cpp src/shapes.cpp)
# What the program prints is what is tested: every step keeps it.
add_test(NAME report COMMAND r2demo)
set_tests_properties(report PROPERTIES PASS_REGULAR_EXPRESSION "scaled 60 volume 24 area 12.57 balance 150 millis 3000 inches 39.37")

add_executable(cdemo src/cdemo.c src/list.c src/util.c)
add_test(NAME clist COMMAND cdemo)
set_tests_properties(clist PROPERTIES PASS_REGULAR_EXPRESSION "items 3 sum 6 square 16")
`,
  'src/geometry.h': `#pragma once

// Steps 1-2.
int scale(int value, int factor);
double volume(double width, double height, double depth);
`,
  'src/geometry.cpp': `#include "geometry.h"

int scale(int value, int factor) { return value * factor; }

double volume(double width, double height, double depth) { return width * height * depth; }
`,
  'src/shapes.h': `#pragma once

#include <string>

// Steps 3-8.
class Shape {
public:
  virtual ~Shape() = default;
  virtual double area() const = 0;
};

class Circle : public Shape {
public:
  explicit Circle(double r) : r_(r) {}
  double area() const override;
  double perimeter() const { return 2 * 3.14159 * r_; }
  void grow(double by) { r_ += by; }
  std::string label() const { return "circle"; }

private:
  double r_;
};

class Square : public Shape {
public:
  explicit Square(double side) : side_(side) {}
  double area() const override { return side_ * side_; }
  int corners() const { return 4; }

private:
  double side_;
};

struct Account {
  long balance = 0;
};

class Units {
public:
  int toMillis(int seconds) { return seconds * 1000; }
};
`,
  'src/shapes.cpp': `#include "shapes.h"

double Circle::area() const { return 3.14159 * r_ * r_; }
`,
  'src/main.cpp': `#include <cstdio>

#include "geometry.h"
#include "shapes.h"

// Step 9: 0.0254 appears twice.
double to_inches(double meters) { return meters / 0.0254; }

int main() {
  int a = scale(2, 3);
  int b = scale(a, 10);
  Circle c(2);
  Account acc;
  acc.balance = 100;
  acc.balance += 50;
  std::printf("scaled %d volume %.0f area %.2f balance %ld millis %d inches %.2f\\n", b, volume(2, 3, 4),
              c.area(), acc.balance, Units().toMillis(3), 1 / 0.0254);
  Square s(2);
  return s.corners() == 4 && c.label() == "circle" ? 0 : 1;
}
`,
  'src/list.h': `#pragma once

#include <stddef.h>

/* Step 14: a list only list.c needs to see inside. */
typedef struct List {
  int items[16];
  size_t size;
} List;

List *list_new(void);
void list_push(List *l, int v);
size_t list_size(const List *l);
void list_free(List *l);
`,
  'src/list.c': `#include "list.h"

#include <stdlib.h>

List *list_new(void) { return calloc(1, sizeof(List)); }

void list_push(List *l, int v) {
  if (l->size < 16)
    l->items[l->size++] = v;
}

size_t list_size(const List *l) { return l->size; }

void list_free(List *l) { free(l); }
`,
  'src/util.h': `#pragma once

/* Steps 10-12. */
#define MAX_ITEMS 64
#define SQUARE(x) ((x) * (x))
#define TWICE(x) ((x) * 2)

int sum(int *values, int n);
`,
  'src/util.c': `#include "util.h"

/* Step 13: used only here. */
int add(int a, int b) { return a + b; }

int sum(int *values, int n) {
  int total = 0;
  for (int i = 0; i < n; ++i)
    total = add(total, values[i]);
  return total;
}
`,
  'src/cdemo.c': `#include <stdio.h>

#include "list.h"
#include "util.h"

int main(void) {
  int v[3] = {1, 2, 3};
  List *l = list_new();
  for (int i = 0; i < 3 && i < MAX_ITEMS; ++i)
    list_push(l, v[i]);
  printf("items %d sum %d square %d\\n", (int)list_size(l), sum(v, 3), SQUARE(TWICE(2)));
  printf("%f\\n", SQUARE(1.5));
  list_free(l);
  return 0;
}
`,
  'DEMO.md': `# R2 demo: change signature, classes, constants and C

Open this folder in opcode, configure and build the CMake preset (or run
\`cmake -S . -B build -G Ninja && cmake --build build && ctest --test-dir build\`):
both tests pass. Every refactoring below opens the preview; **Apply**, then
build and run the tests: they still pass. Then **Edit > Refactor > Undo
Refactoring** (or the preview's Roll back) before the next step: each step
starts from the files as written. The menus are under **Edit > Refactor**.

1. **Change signature.** In \`geometry.h\`, cursor on \`scale\`, **Change
   Signature…** (Ctrl+R Ctrl+S). Move \`factor\` up (Alt+Up), add a parameter
   (Alt+A) \`int offset\` with default \`0\`. The preview changes the header,
   the definition and both calls in \`main.cpp\`. Apply.
   Then open it again and uncheck a call site in the preview: the plan
   becomes partial and *Unsafe*.
2. **Introduce parameter object.** Cursor on \`volume\`, **Introduce
   Parameter Object…**: all three into \`struct VolumeArgs\`. The call in
   \`main.cpp\` becomes \`volume(VolumeArgs{2, 3, 4})\`.
3. **Make static / make const.** In \`shapes.h\`, cursor on \`toMillis\`,
   **Class Members > Make Static**: it uses no \`this\`. Undo, then **Make
   Const**. Try **Make Static** on \`Circle::grow\`: refused, it uses
   \`this\` (\`r_\`), and the preview names the line.
4. **Member ↔ free function.** Cursor on \`Circle::label\`, **Convert to
   Free Function**: \`inline std::string label(const Circle &circle)\` after
   the class, and \`c.label()\` becomes \`label(c)\`. **Convert to Member
   Function** on it takes it back.
5. **Encapsulate field.** Cursor on \`balance\` in \`Account\`, **Encapsulate
   Field…**: \`balance()\`, \`setBalance()\`, field \`balance_\`.
   \`acc.balance += 50\` becomes \`acc.setBalance(acc.balance() + 50)\`.
6. **Extract interface / superclass.** Cursor on \`Circle\`, **Extract
   Interface…**: check \`perimeter\`, name \`HasPerimeter\`; Circle derives
   from it and \`perimeter\` gets \`override\`. Undo, then **Extract
   Superclass…** with \`grow\` only: blocked, \`grow\` uses \`r_\`, which stays
   (*staysBehind*). Check \`r_\` too: still blocked, now because Circle's
   constructor initializes \`r_\` (*ctorInit*), which a base's member
   cannot be.
7. **Pull up / push down.** Cursor on \`Square\`, **Pull Members Up…**:
   \`corners\` moves to the end of \`Shape\`. Then cursor on \`Shape\`,
   **Push Members Down…** with \`corners\`: it goes to both \`Circle\` and
   \`Square\`.
8. **Extract class.** Cursor on \`Account\`, **Extract Class…** with
   \`balance\`, class \`Money\`, member \`money\`: \`acc.balance\` becomes
   \`acc.money.balance\` everywhere. On \`Circle\` with \`r_\` it is blocked:
   the constructor initializes \`r_\` (*ctorInit*).
9. **Replace literal with constant.** In \`main.cpp\`, cursor on \`0.0254\`,
   **Replace Literal with Constant…**: \`kMetersPerInch\`, *Every equal
   literal in the file*: both are replaced and \`constexpr double
   kMetersPerInch = 0.0254;\` goes before \`to_inches\`.
10. **Macro to constant.** In \`util.h\`, cursor on \`MAX_ITEMS\`, **Macros
    and C Linkage > Macro to Constant…**, pick \`enum\`.
11. **Macro to function.** Cursor on \`TWICE\`, **Macro to Function**:
    \`static inline int TWICE(int x)\`. Then \`SQUARE\`: blocked, it is used
    with an \`int\` and a \`double\` (*types*).
12. **Const pointer parameters.** Cursor on \`sum\`, **Add Const to Pointer
    Parameters**: \`const int *values\`, in the header and in \`util.c\`.
13. **File-local.** Open \`util.c\`, **Make Definitions File-Local**: \`add\`
    becomes \`static\`; \`sum\` is declared in \`util.h\` and is not offered.
14. **Opaque handle.** In \`list.h\`, cursor on \`List\`, **Struct to Opaque
    Handle…**, *Move the definition*: \`list.h\` keeps \`typedef struct List
    List;\`, the definition moves to \`list.c\`. Add \`l->size = 0;\` to
    \`cdemo.c\` first and it is blocked: \`cdemo.c\` reads a member.
`,
};

for (const [rel, text] of Object.entries(files)) {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
console.log(`R2 demo written to ${dir}; the steps are in DEMO.md.`);
