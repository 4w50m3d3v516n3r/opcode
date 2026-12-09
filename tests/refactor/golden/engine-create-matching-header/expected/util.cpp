// Small helpers.
#include "util.h"

#include <cstdio>
#include <string>

namespace text {

static int width() { return 4; }

std::string pad(const std::string &s, char fill) {
  std::string out = s;
  while (out.size() < static_cast<size_t>(width()))
    out += fill;
  return out;
}

struct Local {
  int v;
};

int value(Local l) { return l.v; }

} // namespace text

void show(const std::string &s) { std::printf("[%s]\n", s.c_str()); }
