#include <print>
#include <ranges>
#include <string_view>
#include <vector>

int main(int argc, char* argv[]) {
    std::println("Hello from {{name}}!");
    const std::vector<std::string_view> args(argv + 1, argv + argc);
    for (const auto& [i, arg] : std::views::enumerate(args))
        std::println("  argument {}: {}", i + 1, arg);
    return 0;
}
