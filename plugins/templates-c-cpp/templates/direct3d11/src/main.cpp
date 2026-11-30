// {{name}}: a Direct3D 11 starter. Creates a device (hardware, or WARP when no
// GPU is available), a flip-model swap chain, compiles HLSL at runtime and
// draws a triangle on an animated background.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <d3dcompiler.h>
#include <dxgi1_2.h>
#include <wrl/client.h>

#include <cmath>
#include <initializer_list>

using Microsoft::WRL::ComPtr;

namespace {

constexpr char kShader[] = R"(
struct VSOut { float4 pos : SV_Position; float4 color : COLOR; };

VSOut vs_main(uint id : SV_VertexID) {
    const float2 p[3] = { float2(0.0, 0.6), float2(0.55, -0.45), float2(-0.55, -0.45) };
    const float3 c[3] = { float3(0.96, 0.66, 0.17), float3(0.25, 0.80, 0.55), float3(0.30, 0.50, 1.00) };
    VSOut o;
    o.pos = float4(p[id], 0.0, 1.0);
    o.color = float4(c[id], 1.0);
    return o;
}

float4 ps_main(VSOut i) : SV_Target { return i.color; }
)";

struct Renderer {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<IDXGISwapChain1> swapChain;
    ComPtr<ID3D11RenderTargetView> target;
    ComPtr<ID3D11VertexShader> vs;
    ComPtr<ID3D11PixelShader> ps;
    UINT width = 0, height = 0;

    bool Init(HWND hwnd) {
        const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
        HRESULT hr = E_FAIL;
        for (D3D_DRIVER_TYPE type : {D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP}) {
            hr = D3D11CreateDevice(nullptr, type, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, levels, 2,
                                   D3D11_SDK_VERSION, &device, nullptr, &context);
            if (SUCCEEDED(hr)) break;
        }
        if (FAILED(hr)) return false;

        ComPtr<IDXGIDevice> dxgiDevice;
        ComPtr<IDXGIAdapter> adapter;
        ComPtr<IDXGIFactory2> factory;
        if (FAILED(device.As(&dxgiDevice)) || FAILED(dxgiDevice->GetAdapter(&adapter)) ||
            FAILED(adapter->GetParent(IID_PPV_ARGS(&factory))))
            return false;
        DXGI_SWAP_CHAIN_DESC1 desc{};
        desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        desc.SampleDesc.Count = 1;
        desc.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
        desc.BufferCount = 2;
        desc.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
        if (FAILED(factory->CreateSwapChainForHwnd(device.Get(), hwnd, &desc, nullptr, nullptr, &swapChain)))
            return false;
        return CompileShaders() && CreateTarget();
    }

    bool CompileShaders() {
        ComPtr<ID3DBlob> vsCode, psCode, errors;
        auto compile = [&](const char* entry, const char* profile, ComPtr<ID3DBlob>& out) {
            HRESULT hr = D3DCompile(kShader, sizeof kShader - 1, "shader.hlsl", nullptr, nullptr, entry, profile, 0, 0,
                                    &out, &errors);
            if (FAILED(hr) && errors)
                OutputDebugStringA(static_cast<const char*>(errors->GetBufferPointer()));
            return SUCCEEDED(hr);
        };
        if (!compile("vs_main", "vs_5_0", vsCode) || !compile("ps_main", "ps_5_0", psCode)) return false;
        return SUCCEEDED(device->CreateVertexShader(vsCode->GetBufferPointer(), vsCode->GetBufferSize(), nullptr, &vs)) &&
               SUCCEEDED(device->CreatePixelShader(psCode->GetBufferPointer(), psCode->GetBufferSize(), nullptr, &ps));
    }

    bool CreateTarget() {
        ComPtr<ID3D11Texture2D> back;
        if (FAILED(swapChain->GetBuffer(0, IID_PPV_ARGS(&back)))) return false;
        D3D11_TEXTURE2D_DESC d;
        back->GetDesc(&d);
        width = d.Width;
        height = d.Height;
        return SUCCEEDED(device->CreateRenderTargetView(back.Get(), nullptr, &target));
    }

    void Resize(UINT w, UINT h) {
        if (!swapChain || w == 0 || h == 0 || (w == width && h == height)) return;
        context->OMSetRenderTargets(0, nullptr, nullptr);
        target.Reset();
        swapChain->ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, 0);
        CreateTarget();
    }

    void Render(float t) {
        const float clear[4] = {0.08f + 0.04f * std::sin(t), 0.09f, 0.12f + 0.04f * std::cos(t * 0.7f), 1.0f};
        context->ClearRenderTargetView(target.Get(), clear);
        D3D11_VIEWPORT vp{0, 0, static_cast<float>(width), static_cast<float>(height), 0, 1};
        context->RSSetViewports(1, &vp);
        ID3D11RenderTargetView* rtv = target.Get();
        context->OMSetRenderTargets(1, &rtv, nullptr);
        context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        context->VSSetShader(vs.Get(), nullptr, 0);
        context->PSSetShader(ps.Get(), nullptr, 0);
        context->Draw(3, 0);
        swapChain->Present(1, 0);
    }
};

Renderer g_renderer;

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
    case WM_SIZE:
        g_renderer.Resize(LOWORD(lParam), HIWORD(lParam));
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProc(hwnd, msg, wParam, lParam);
}

}  // namespace

int WINAPI WinMain(HINSTANCE instance, HINSTANCE, LPSTR, int show) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    WNDCLASSEX wc{};
    wc.cbSize = sizeof wc;
    wc.lpfnWndProc = WndProc;
    wc.hInstance = instance;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    wc.lpszClassName = L"{{nameIdent}}Window";
    RegisterClassEx(&wc);
    HWND hwnd = CreateWindowEx(0, wc.lpszClassName, L"{{name}} (Direct3D 11)", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT,
                               CW_USEDEFAULT, 960, 600, nullptr, nullptr, instance, nullptr);
    if (!hwnd || !g_renderer.Init(hwnd)) {
        MessageBox(nullptr, L"Direct3D 11 could not be initialised.", L"{{name}}", MB_ICONERROR);
        return 1;
    }
    ShowWindow(hwnd, show);

    LARGE_INTEGER freq, start, now;
    QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&start);
    MSG msg{};
    while (msg.message != WM_QUIT) {
        if (PeekMessage(&msg, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&msg);
            DispatchMessage(&msg);
            continue;
        }
        QueryPerformanceCounter(&now);
        g_renderer.Render(static_cast<float>(now.QuadPart - start.QuadPart) / static_cast<float>(freq.QuadPart));
    }
    return static_cast<int>(msg.wParam);
}
