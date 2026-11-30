// Echo client: connects (retrying while the server starts), sends a few
// lines and prints what comes back.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <string>
#include <thread>

#include "net.hpp"

using net::ip::tcp;

int main(int argc, char** argv) {
    const auto port = static_cast<unsigned short>(argc > 1 ? std::atoi(argv[1]) : kDefaultPort);
    try {
        net::io_context io;
        tcp::socket socket(io);
        const tcp::endpoint server(net::ip::make_address("127.0.0.1"), port);
        for (int attempt = 0;; ++attempt) {
            try {
                socket.connect(server);
                break;
            } catch (const std::exception&) {
                if (attempt == 50) throw;
                socket.close();
                std::this_thread::sleep_for(std::chrono::milliseconds(100));
            }
        }
        for (const std::string message : {"hello", "from", "{{name}}"}) {
            net::write(socket, net::buffer(message));
            std::string reply(message.size(), '\0');
            net::read(socket, net::buffer(reply));
            std::printf("echo: %s\n", reply.c_str());
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "client: %s (is the server running?)\n", e.what());
        return 1;
    }
    return 0;
}
