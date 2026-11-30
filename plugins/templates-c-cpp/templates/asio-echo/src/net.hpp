#pragma once
// One include for both flavours: Boost.Asio or standalone ASIO.
{{#asio_boost}}
#include <boost/asio.hpp>
namespace net = boost::asio;
{{/asio_boost}}
{{#asio_standalone}}
#include <asio.hpp>
namespace net = asio;
{{/asio_standalone}}

inline constexpr unsigned short kDefaultPort = {{port}};
