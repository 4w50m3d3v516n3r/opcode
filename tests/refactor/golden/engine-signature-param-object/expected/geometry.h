#pragma once

namespace geo {

struct LabelPlace {
  int x;
  int y;
  int size = 12;
};

/// Draws a label.
int label(const char *text, const LabelPlace &at);

} // namespace geo
