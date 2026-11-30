// Async TCP echo server (C++20 coroutines). Listens on 127.0.0.1 only, so
// Windows Firewall does not ask for network access.
#include <cstdio>
#include <cstdlib>
#include <exception>

#include "net.hpp"

using net::ip::tcp;

net::awaitable<void> session(tcp::socket socket) {
    try {
        char data[1024];
        for (;;) {
            const std::size_t n = co_await socket.async_read_some(net::buffer(data), net::use_awaitable);
            co_await net::async_write(socket, net::buffer(data, n), net::use_awaitable);
        }
    } catch (const std::exception&) {
        // client closed the connection
    }
}

net::awaitable<void> listen(unsigned short port) {
    const auto executor = co_await net::this_coro::executor;
    tcp::acceptor acceptor(executor, {net::ip::make_address("127.0.0.1"), port});
    std::printf("echo server listening on 127.0.0.1:%u\n", port);
    std::fflush(stdout);
    for (;;) {
        tcp::socket socket = co_await acceptor.async_accept(net::use_awaitable);
        net::co_spawn(executor, session(std::move(socket)), net::detached);
    }
}

int main(int argc, char** argv) {
    const auto port = static_cast<unsigned short>(argc > 1 ? std::atoi(argv[1]) : kDefaultPort);
    try {
        net::io_context io(1);
        net::signal_set signals(io, SIGINT, SIGTERM);
        signals.async_wait([&](auto, auto) { io.stop(); });
        net::co_spawn(io, listen(port), net::detached);
        io.run();
    } catch (const std::exception& e) {
        std::fprintf(stderr, "server: %s\n", e.what());
        return 1;
    }
    return 0;
}
