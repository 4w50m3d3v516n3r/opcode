#pragma once

#include <string>
#include "pad.h"

namespace text {

inline std::string title(const std::string &s) { return pad(s, 8) + "|"; }

} // namespace text
