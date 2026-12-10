#pragma once

#include <cstdio>

class Logger {
public:
  void setLevel(int level) { level_ = level; }
  bool enabled(int level) const { return level >= level_; }
protected:
  int level_ = 0;
};

class FileLogger : public Logger {
public:
  void write(const char *line);

private:
  std::FILE *out_ = stderr;
};
