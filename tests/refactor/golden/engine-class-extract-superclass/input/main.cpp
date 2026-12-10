#include "logger.h"

int main() {
  FileLogger log;
  log.setLevel(1);
  log.write("hello\n");
  return 0;
}
