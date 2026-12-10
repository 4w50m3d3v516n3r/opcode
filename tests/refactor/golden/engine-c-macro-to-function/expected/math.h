#pragma once

#define SQUARE(x) ((x) * (x))
static inline int CLAMP(int v, int lo, int hi) { return ((v) < (lo) ? (lo) : (v) > (hi) ? (hi) : (v)); }
#define RESET(x) ((x) = 0)
#define STR(x) #x
