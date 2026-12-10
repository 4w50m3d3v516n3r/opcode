#include "logger.h"

void FileLogger::write(const char *line) {
  if (enabled(1))
    std::fputs(line, out_);
}
