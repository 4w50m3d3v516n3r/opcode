#pragma once

struct Point;

/// A new struct Point, zeroed, or NULL when out of memory.
struct Point *point_create(void);
/// Frees what point_create returned; NULL is ignored.
void point_destroy(struct Point *p);

int point_sum(const struct Point *p);
