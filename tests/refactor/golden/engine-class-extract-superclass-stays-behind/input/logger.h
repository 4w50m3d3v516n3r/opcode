#pragma once

#include <cstdio>

class FileLogger {
public:
  void setLevel(int level) { level_ = level; }
  bool enabled(int level) const { return level >= level_; }
  void write(const char *line);

private:
  int level_ = 0;
  std::FILE *out_ = stderr;
};
