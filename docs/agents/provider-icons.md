# Provider Icons

## Rule for new providers

Every search provider must declare an `iconAsset` in `src/utils/searchProviders.ts` and have a matching entry in the typed logo map in `src/components/ProviderIcon/ProviderGlyph.tsx`.

Use the provider's SVG from [SVGL](https://svgl.app/) when one is listed. Bundle the SVG locally under `src/assets/provider-icons/`; do not load logos from SVGL at runtime. When SVGL offers separate light and dark assets, register both and select them with the existing appearance theme. Add the exact SVGL asset URL to the source list below.

Add every bundled SVG filename to `providerIcons.sourceFiles` in `extension-artifacts.json`. The build records the emitted SVG inventory and fails if a registered asset is missing; `npm run check:extension` verifies the full inventory again.

All provider logos use the shared icon slot in `global.css`. It centers the SVG, fits it within the slot while preserving its aspect ratio, and leaves an inset around it. The right-side typing hint uses the full 14px slot to preserve room for its label. Keep the source SVG's viewBox and use the shared fit for new providers.

If SVGL has no matching logo, use a neutral fallback or a clearly documented local mark. Do not draw a lookalike brand logo and present it as the official mark.

## Current assets

| Provider          | Bundled asset                         | SVGL source                                                                                                                                                     |
| ----------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google            | `google.svg`                          | [`google.svg`](https://svgl.app/library/google.svg)                                                                                                             |
| Google Maps       | `google-maps.svg`                     | [`googleMaps.svg`](https://svgl.app/library/googleMaps.svg)                                                                                                     |
| YouTube           | `youtube.svg`                         | [`youtube.svg`](https://svgl.app/library/youtube.svg)                                                                                                           |
| ChatGPT           | `openai-light.svg`, `openai-dark.svg` | [`openai.svg`](https://svgl.app/library/openai.svg), [`openai_dark.svg`](https://svgl.app/library/openai_dark.svg)                                              |
| Claude            | `claude.svg`                          | [`claude-ai-icon.svg`](https://svgl.app/library/claude-ai-icon.svg)                                                                                             |
| Perplexity        | `perplexity.svg`                      | [`perplexity.svg`](https://svgl.app/library/perplexity.svg)                                                                                                     |
| X                 | `x-light.svg`, `x-dark.svg`           | [`x.svg`](https://svgl.app/library/x.svg), [`x_dark.svg`](https://svgl.app/library/x_dark.svg)                                                                  |
| Yahoo             | Local `Y!` fallback                   | No Yahoo entry was returned by the SVGL search API on 2026-11-19.                                                                                               |
| Bing              | `bing.svg`                            | [`bing.svg`](https://svgl.app/library/bing.svg)                                                                                                                 |
| DuckDuckGo        | `duckduckgo.svg`                      | [`duckduckgo.svg`](https://svgl.app/library/duckduckgo.svg)                                                                                                     |
| Gemini            | `gemini.svg`                          | [`gemini.svg`](https://svgl.app/library/gemini.svg)                                                                                                             |
| Microsoft Copilot | `microsoft-copilot.svg`               | [`microsoft-copilot.svg`](https://svgl.app/library/microsoft-copilot.svg)                                                                                       |
| Grok              | `grok.svg`, `grok-dark.svg`           | [`grok-light.svg`](https://svgl.app/library/grok-light.svg), [`grok-dark.svg`](https://svgl.app/library/grok-dark.svg)                                          |
| DeepSeek          | `deepseek.svg`                        | [`deepseek.svg`](https://svgl.app/library/deepseek.svg)                                                                                                         |
| Twitch            | `twitch.svg`                          | [`twitch.svg`](https://svgl.app/library/twitch.svg)                                                                                                             |
| TikTok            | `tiktok-light.svg`, `tiktok-dark.svg` | [`tiktok-icon-light.svg`](https://svgl.app/library/tiktok-icon-light.svg), [`tiktok-icon-dark.svg`](https://svgl.app/library/tiktok-icon-dark.svg)              |
| Reddit            | `reddit.svg`                          | [`reddit.svg`](https://svgl.app/library/reddit.svg)                                                                                                             |
| Bluesky           | `bluesky.svg`                         | [`bluesky.svg`](https://svgl.app/library/bluesky.svg)                                                                                                           |
| Threads           | `threads.svg`, `threads-dark.svg`     | [`threads.svg`](https://svgl.app/library/threads.svg), [`threads_dark.svg`](https://svgl.app/library/threads_dark.svg)                                          |
| Instagram         | `instagram.svg`                       | [`instagram-icon.svg`](https://svgl.app/library/instagram-icon.svg)                                                                                             |
| Facebook          | `facebook.svg`                        | [`facebook-icon.svg`](https://svgl.app/library/facebook-icon.svg)                                                                                               |
| LinkedIn          | `linkedin.svg`                        | [`linkedin.svg`](https://svgl.app/library/linkedin.svg)                                                                                                         |
| Pinterest         | `pinterest.svg`                       | [`pinterest.svg`](https://svgl.app/library/pinterest.svg)                                                                                                       |
| Mastodon          | `mastodon.svg`                        | [`mastodon.svg`](https://svgl.app/library/mastodon.svg)                                                                                                         |
| eBay              | `ebay.svg`                            | [`ebay.svg`](https://svgl.app/library/ebay.svg)                                                                                                                 |
| AliExpress        | `aliexpress.svg`                      | [`aliexpress-icon.svg`](https://svgl.app/library/aliexpress-icon.svg)                                                                                           |
| GitHub            | `github-light.svg`, `github-dark.svg` | [`github_light.svg`](https://svgl.app/library/github_light.svg), [`github_dark.svg`](https://svgl.app/library/github_dark.svg)                                  |
| GitLab            | `gitlab.svg`                          | [`gitlab.svg`](https://svgl.app/library/gitlab.svg)                                                                                                             |
| Stack Overflow    | `stackoverflow.svg`                   | [`stackoverflow.svg`](https://svgl.app/library/stackoverflow.svg)                                                                                               |
| npm               | `npm.svg`                             | [`npm.svg`](https://svgl.app/library/npm.svg)                                                                                                                   |
| Hugging Face      | `hugging-face.svg`                    | [`hugging_face.svg`](https://svgl.app/library/hugging_face.svg)                                                                                                 |
| Sourcegraph       | `sourcegraph.svg`                     | [`sourcegraph.svg`](https://svgl.app/library/sourcegraph.svg)                                                                                                   |
| Spotify           | `spotify.svg`                         | [`spotify.svg`](https://svgl.app/library/spotify.svg)                                                                                                           |
| Chrome Web Store  | Local `WebStoreGlyph`                 | Documented local geometric mark in `src/components/results/ResultGlyph/WebStoreGlyph.tsx` (shared by `ResultGlyph`, `ProviderGlyph`, and `TabPreviewFallback`). |
