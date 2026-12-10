#pragma once

static inline int SQUARE(int x) { return ((x) * (x)); }
#define CLAMP(v, lo, hi) ((v) < (lo) ? (lo) : (v) > (hi) ? (hi) : (v))
#define RESET(x) ((x) = 0)
#define STR(x) #x
