// {{name}}: a modern command-line tool with CLI11, fmt and spdlog.
#include <CLI/CLI.hpp>
#include <fmt/color.h>
#include <fmt/core.h>
#include <spdlog/spdlog.h>

#include <string>

int main(int argc, char** argv) {
    CLI::App app{"{{name}}: a modern C++ command-line tool"};
    std::string name = "world";
    int repeat = 1;
    bool verbose = false;
    app.add_option("-n,--name", name, "Who to greet")->capture_default_str();
    app.add_option("-r,--repeat", repeat, "How many times")->check(CLI::Range(1, 100));
    app.add_flag("-v,--verbose", verbose, "Show debug logging");
    CLI11_PARSE(app, argc, argv);

    spdlog::set_level(verbose ? spdlog::level::debug : spdlog::level::info);
    spdlog::debug("arguments: name={}, repeat={}", name, repeat);
    for (int i = 0; i < repeat; ++i)
        fmt::print(fmt::emphasis::bold, "Hello, {}!\n", name);
    spdlog::info("greeted {} {} time(s)", name, repeat);
    return 0;
}
