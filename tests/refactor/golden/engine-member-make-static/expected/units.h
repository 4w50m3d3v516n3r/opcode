#pragma once

class Units {
public:
  [[nodiscard]] static int toMillis(int seconds);
  int scaled(int seconds) const { return toMillis(seconds) * factor_; }

private:
  int factor_ = 2;
};
