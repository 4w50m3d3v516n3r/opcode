#pragma once

class Units {
public:
  [[nodiscard]] int toMillis(int seconds) const;
  int scaled(int seconds) const { return toMillis(seconds) * factor_; }

private:
  int factor_ = 2;
};
