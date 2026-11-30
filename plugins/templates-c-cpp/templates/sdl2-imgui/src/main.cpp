// {{name}}: an SDL2 + Dear ImGui tool app (SDL_Renderer backend, no OpenGL loader).
#include <SDL.h>
#include <imgui.h>
#include <imgui_impl_sdl2.h>
#include <imgui_impl_sdlrenderer2.h>

#include <array>
#include <cmath>

int main(int, char**) {
    if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_TIMER) != 0) {
        SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "{{name}}", SDL_GetError(), nullptr);
        return 1;
    }
    SDL_SetHint(SDL_HINT_IME_SHOW_UI, "1");
    SDL_Window* window = SDL_CreateWindow("{{name}}", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, 1100, 700,
                                          SDL_WINDOW_RESIZABLE | SDL_WINDOW_ALLOW_HIGHDPI);
    SDL_Renderer* renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_PRESENTVSYNC | SDL_RENDERER_ACCELERATED);
    if (!renderer) renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_SOFTWARE);
    if (!window || !renderer) {
        SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "{{name}}", SDL_GetError(), nullptr);
        return 1;
    }

    IMGUI_CHECKVERSION();
    ImGui::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
    io.IniFilename = nullptr;
    ImGui::StyleColorsDark();
    ImGui_ImplSDL2_InitForSDLRenderer(window, renderer);
    ImGui_ImplSDLRenderer2_Init(renderer);

    float frequency = 1.5f;
    float amplitude = 0.8f;
    ImVec4 background{0.09f, 0.10f, 0.12f, 1.0f};
    bool showDemo = false;
    std::array<float, 120> samples{};

    bool running = true;
    while (running) {
        SDL_Event e;
        while (SDL_PollEvent(&e)) {
            ImGui_ImplSDL2_ProcessEvent(&e);
            if (e.type == SDL_QUIT) running = false;
            if (e.type == SDL_WINDOWEVENT && e.window.event == SDL_WINDOWEVENT_CLOSE &&
                e.window.windowID == SDL_GetWindowID(window))
                running = false;
        }
        ImGui_ImplSDLRenderer2_NewFrame();
        ImGui_ImplSDL2_NewFrame();
        ImGui::NewFrame();

        const float t = static_cast<float>(ImGui::GetTime());
        for (size_t i = 0; i < samples.size(); ++i)
            samples[i] = amplitude * std::sin(frequency * (t + static_cast<float>(i) * 0.05f));

        ImGui::SetNextWindowPos({20, 20}, ImGuiCond_FirstUseEver);
        ImGui::SetNextWindowSize({420, 300}, ImGuiCond_FirstUseEver);
        ImGui::Begin("{{name}}");
        ImGui::TextUnformatted("An SDL2 + Dear ImGui tool app.");
        ImGui::SliderFloat("Frequency", &frequency, 0.1f, 10.0f);
        ImGui::SliderFloat("Amplitude", &amplitude, 0.0f, 1.0f);
        ImGui::PlotLines("Signal", samples.data(), static_cast<int>(samples.size()), 0, nullptr, -1.0f, 1.0f, {0, 80});
        ImGui::ColorEdit3("Background", &background.x);
        ImGui::Checkbox("Show the Dear ImGui demo", &showDemo);
        ImGui::Text("%.1f FPS", io.Framerate);
        ImGui::End();
        if (showDemo) ImGui::ShowDemoWindow(&showDemo);

        ImGui::Render();
        SDL_RenderSetScale(renderer, io.DisplayFramebufferScale.x, io.DisplayFramebufferScale.y);
        SDL_SetRenderDrawColor(renderer, static_cast<Uint8>(background.x * 255), static_cast<Uint8>(background.y * 255),
                               static_cast<Uint8>(background.z * 255), 255);
        SDL_RenderClear(renderer);
        ImGui_ImplSDLRenderer2_RenderDrawData(ImGui::GetDrawData(), renderer);
        SDL_RenderPresent(renderer);
    }

    ImGui_ImplSDLRenderer2_Shutdown();
    ImGui_ImplSDL2_Shutdown();
    ImGui::DestroyContext();
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
